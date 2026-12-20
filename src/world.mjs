// VoxelMC Dedicated Server Core — flat/basic world generator and chunk encoder for protocol 47.
import { PacketWriter } from './protocol.mjs';

export const BLOCK = {
  AIR: 0,
  STONE: 1,
  GRASS: 2,
  DIRT: 3,
  BEDROCK: 7,
  WATER: 9,
  SAND: 12,
  OAK_LOG: 17,
  OAK_LEAVES: 18,
  GOLD_ORE: 32,
  IRON_ORE: 33,
  COAL_ORE: 34,
  DIAMOND_ORE: 56,
};

export class Chunk {
  constructor(cx, cz, ground = 64, sea = 63) {
    this.cx = cx;
    this.cz = cz;
    this.ground = ground;
    this.sea = sea;
    // 16 * 256 * 16 block ids, kept as bytes. Metadata is all zero for this MVP.
    this.blocks = Buffer.alloc(16 * 16 * 256);
    this.generate();
  }
  idx(x, y, z) {
    return (y * 16 + z) * 16 + x;
  }
  get(x, y, z) {
    if (y < 0 || y >= 256) return 0;
    return this.blocks[this.idx(x & 15, y, z & 15)];
  }
  set(x, y, z, id, meta = 0) {
    if (y < 0 || y >= 256) return;
    this.blocks[this.idx(x & 15, y, z & 15)] = id & 0xff;
    if (meta) this.metaSet(x, y, z, meta);
  }
  metaSet() {}
  generate() {
    const h = this.ground;
    for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) {
      const wx = this.cx * 16 + x, wz = this.cz * 16 + z;
      // tiny deterministic variation so the world is not perfectly flat visually
      const wobble = ((Math.abs(wx * 31 + wz * 17) % 5) === 0) ? 1 : 0;
      const top = h + wobble;
      for (let y = 0; y <= top; y++) {
        let id = BLOCK.STONE;
        if (y === 0) id = BLOCK.BEDROCK;
        else if (y === top) id = BLOCK.GRASS;
        else if (y >= top - 3) id = BLOCK.DIRT;
        else if (y < 16 && (wx * 7 + wz * 13 + y * 3) % 71 === 0) id = BLOCK.COAL_ORE;
        else if (y < 48 && (wx * 11 + wz * 5 + y * 7) % 97 === 0) id = BLOCK.IRON_ORE;
        this.set(x, y, z, id);
      }
      // a few trees, deterministic and simple
      if ((wx & 15) === 8 && (wz & 15) === 8 && Math.abs(wx + wz) % 64 < 12) {
        for (let y = top + 1; y <= top + 5; y++) this.set(x, y, z, BLOCK.OAK_LOG);
        for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
          if (Math.abs(dx) + Math.abs(dz) > 3) continue;
          for (let dy = top + 4; dy <= top + 6; dy++) {
            if (x + dx >= 0 && x + dx < 16 && z + dz >= 0 && z + dz < 16) this.set(x + dx, dy, z + dz, BLOCK.OAK_LEAVES);
          }
        }
      }
    }
  }
  // protocol 47 chunk data: blocks (4096) + meta (2048) + block light (2048) + sky light (2048)
  sectionData(section) {
    const out = Buffer.alloc(8192);
    const y0 = section * 16;
    for (let y = 0; y < 16; y++) {
      const ay = y0 + y;
      for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) {
        const i = y * 256 + z * 16 + x;
        out[i] = this.get(x, ay, z);
      }
    }
    // metadata, block light, sky light occupy the remaining 6144 bytes and are left zero / filled below
    const light = 2048 + 0;
    out.fill(0, 4096, 4096 + 2048); // metadata
    out.fill(0, 4096 + 2048, 4096 + 2048 + 2048); // block light
    out.fill(0xff, 4096 + 2048 + 2048, 8192); // sky light
    void light;
    return out;
  }
  packet(cx, cz) {
    const mask = 0b11111; // sections 0..4 (y 0..79)
    const sections = [];
    for (let s = 0; s < 5; s++) if (mask & (1 << s)) sections.push(this.sectionData(s));
    const data = Buffer.concat(sections);
    const p = new PacketWriter(0x21);
    p.i32(cx).i32(cz).bool(true).u16(mask).varInt(data.length).raw(data);
    return p.build();
  }
}

export class World {
  constructor(opts = {}) {
    this.ground = Number(opts.ground) || 64;
    this.sea = Number(opts.sea) || 63;
    this.chunks = new Map();
    this.edits = new Map();
  }
  key(cx, cz) { return cx + ',' + cz; }
  chunk(cx, cz) {
    const k = this.key(cx, cz);
    if (!this.chunks.has(k)) this.chunks.set(k, new Chunk(cx, cz, this.ground, this.sea));
    return this.chunks.get(k);
  }
  getBlock(x, y, z) {
    const cx = Math.floor(x / 16), cz = Math.floor(z / 16);
    const lx = ((x % 16) + 16) % 16, lz = ((z % 16) + 16) % 16;
    return this.chunk(cx, cz).get(lx, y, lz);
  }
  setBlock(x, y, z, id, meta = 0) {
    const cx = Math.floor(x / 16), cz = Math.floor(z / 16);
    const lx = ((x % 16) + 16) % 16, lz = ((z % 16) + 16) % 16;
    this.chunk(cx, cz).set(lx, y, lz, id, meta);
    this.edits.set(`${x},${y},${z}`, { x, y, z, id, meta });
  }
  surfaceY(x, z) {
    const cx = Math.floor(x / 16), cz = Math.floor(z / 16);
    const lx = ((x % 16) + 16) % 16, lz = ((z % 16) + 16) % 16;
    const ch = this.chunk(cx, cz);
    for (let y = 255; y >= 0; y--) if (ch.get(lx, y, lz)) return y;
    return 0;
  }
}
