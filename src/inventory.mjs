// VoxelMC Dedicated Server Core — basic player inventory for protocol 47 (MC 1.8.9).
// Small, self-contained module: a flat 36-slot inventory with a 9-slot hotbar,
// simple item stacking, and protocol 47 Slot / Position codec helpers.
import { PacketWriter } from './protocol.mjs';
import { BLOCK } from './world.mjs';

export const INVENTORY_SIZE = 36;
export const HOTBAR_SIZE = 9;

// Block ID -> dropped item ID. In protocol 47, block-items share the block ID,
// while non-block items use IDs >= 256 (coal = 263, diamond = 264, ...).
export const DROPS = {
  [BLOCK.STONE]: 4,         // cobblestone
  [BLOCK.GRASS]: BLOCK.DIRT,
  [BLOCK.DIRT]: BLOCK.DIRT,
  [BLOCK.BEDROCK]: 0,
  [BLOCK.WATER]: 0,
  [BLOCK.SAND]: BLOCK.SAND,
  [BLOCK.OAK_LOG]: BLOCK.OAK_LOG,
  [BLOCK.OAK_LEAVES]: 0,    // saplings/apples omitted in MVP
  [BLOCK.GOLD_ORE]: BLOCK.GOLD_ORE,
  [BLOCK.IRON_ORE]: BLOCK.IRON_ORE,
  [BLOCK.COAL_ORE]: 263,    // coal
  [BLOCK.DIAMOND_ORE]: 264, // diamond
};

// Blocks a player may place when holding the matching block-item.
export const PLACEABLE = new Set([
  BLOCK.STONE, 4 /* cobblestone */, BLOCK.DIRT, BLOCK.GRASS, BLOCK.SAND,
  BLOCK.OAK_LOG, BLOCK.OAK_LEAVES, BLOCK.GOLD_ORE, BLOCK.IRON_ORE,
  BLOCK.COAL_ORE, BLOCK.DIAMOND_ORE
]);

// Small name -> item id table for /give and tests (protocol 47 numeric ids).
export const ITEM_BY_NAME = {
  stone: BLOCK.STONE, cobblestone: 4, dirt: BLOCK.DIRT, grass: BLOCK.GRASS,
  sand: BLOCK.SAND, log: BLOCK.OAK_LOG, oak_log: BLOCK.OAK_LOG,
  leaves: BLOCK.OAK_LEAVES, bedrock: BLOCK.BEDROCK,
  coal_ore: BLOCK.COAL_ORE, iron_ore: BLOCK.IRON_ORE, gold_ore: BLOCK.GOLD_ORE,
  diamond_ore: BLOCK.DIAMOND_ORE, coal: 263, iron_ingot: 265, diamond: 264,
  apple: 260, stick: 284
};

export function itemIdFromName(name) {
  const key = String(name || '').toLowerCase().replace(/^minecraft:/, '').replace(/ /g, '_');
  if (ITEM_BY_NAME[key]) return ITEM_BY_NAME[key];
  const n = Number(key);
  return Number.isFinite(n) && n > 0 && n <= 32767 ? Math.floor(n) : 0;
}

export function dropForBlock(id) {
  return DROPS[id] || 0;
}

// --- protocol 47 helpers ---------------------------------------------------

// 26-bit x, 12-bit y, 26-bit z packed into a long (as specified by wiki.vg).
export function encodePosition(x, y, z) {
  const bx = BigInt(x) & 0x3ffffffn;
  const by = BigInt(y) & 0xfffn;
  const bz = BigInt(z) & 0x3ffffffn;
  return (bx << 38n) | (by << 26n) | bz;
}

export function decodePosition(packed) {
  let x = Number((packed >> 38n) & 0x3ffffffn);
  let y = Number((packed >> 26n) & 0xfffn);
  let z = Number(packed & 0x3ffffffn);
  if (x >= 0x2000000) x -= 0x4000000;   // sign-extend 26-bit
  if (y >= 0x800) y -= 0x1000;          // sign-extend 12-bit
  if (z >= 0x2000000) z -= 0x4000000;
  return { x, y, z };
}

export function writePosition(writer, x, y, z) {
  const packed = encodePosition(x, y, z);
  writer.i64({ hi: Number(packed >> 32n) | 0, lo: Number(packed & 0xffffffffn) });
  return writer;
}

export function readPosition(reader) {
  const { hi, lo } = reader.i64();
  return decodePosition((BigInt(hi) << 32n) | BigInt(lo >>> 0));
}

// Slot: short id (-1 = empty), byte count, short damage, then a TAG_End byte
// (0x00) for "no NBT". Full NBT tags are not supported by this MVP.
export function writeSlot(writer, slot) {
  if (!slot || slot.id < 0) {
    writer.i16(-1);
  } else {
    writer.i16(slot.id).i8(slot.count).i16(slot.damage || 0).u8(0);
  }
  return writer;
}

export function readSlot(reader) {
  const id = reader.i16();
  if (id < 0) return null;
  const count = reader.i8();
  const damage = reader.i16();
  if (reader.left > 0) {
    const tag = reader.u8();
    if (tag !== 0) {
      // Arbitrary NBT is intentionally not parsed; plain block items never
      // carry it. The remaining bytes are left for the caller to skip.
    }
  }
  return { id, count, damage };
}

// --- inventory -------------------------------------------------------------

export class Inventory {
  constructor() {
    this.slots = new Array(INVENTORY_SIZE).fill(null); // { id, count, damage }
    this.heldSlot = 0;
  }
  get(slot) {
    return this.slots[slot] || null;
  }
  set(slot, id, count = 1, damage = 0) {
    if (slot < 0 || slot >= INVENTORY_SIZE) return;
    this.slots[slot] = id > 0 ? { id, count, damage } : null;
  }
  // Add items, stacking first. Returns the list of slot indices that changed.
  add(id, count = 1, damage = 0) {
    const changed = [];
    if (!(id > 0) || !(count > 0)) return changed;
    for (let i = 0; i < INVENTORY_SIZE && count > 0; i++) {
      const s = this.slots[i];
      if (s && s.id === id && s.damage === damage && s.count < 64) {
        const n = Math.min(64 - s.count, count);
        s.count += n; count -= n; changed.push(i);
      }
    }
    for (let i = 0; i < INVENTORY_SIZE && count > 0; i++) {
      if (!this.slots[i]) {
        const n = Math.min(64, count);
        this.slots[i] = { id, count: n, damage };
        count -= n; changed.push(i);
      }
    }
    return changed;
  }
  consumeHeld(count = 1) {
    const i = this.heldSlot;
    const s = this.slots[i];
    if (!s || s.count < count) return false;
    s.count -= count;
    if (s.count <= 0) this.slots[i] = null;
    return true;
  }
  heldItem() {
    return this.get(this.heldSlot);
  }
}

export function createStarterInventory() {
  const inv = new Inventory();
  inv.set(0, BLOCK.STONE, 64);
  inv.set(1, BLOCK.DIRT, 64);
  inv.set(2, BLOCK.GRASS, 64);
  inv.set(3, BLOCK.OAK_LOG, 64);
  inv.set(4, BLOCK.SAND, 64);
  return inv;
}

// --- packet builders -------------------------------------------------------

export function windowItemsPacket(inv) {
  const p = new PacketWriter(0x30).u8(0).i16(INVENTORY_SIZE);
  for (let i = 0; i < INVENTORY_SIZE; i++) writeSlot(p, inv.slots[i]);
  return p.build();
}

export function setSlotPacket(slot, item) {
  const p = new PacketWriter(0x2f).u8(0).i16(slot);
  writeSlot(p, item);
  return p.build();
}

export function heldItemPacket(slot) {
  return new PacketWriter(0x09).i8(slot).build();
}

// Protocol 47 block state id: 12-bit block id in the high bits, 4-bit meta low.
export function blockStateId(id, meta = 0) {
  return ((id & 0xfff) << 4) | (meta & 0xf);
}

export function blockChangePacket(x, y, z, id, meta = 0) {
  const p = new PacketWriter(0x23);
  writePosition(p, x, y, z);
  p.varInt(blockStateId(id, meta));
  return p.build();
}
