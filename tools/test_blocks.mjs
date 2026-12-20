// Protocol 47 smoke test for block placement / digging / inventory sync.
// Starts an in-process VoxelServer, connects with a raw protocol client, sends
// Player Block Placement + Player Digging, and verifies the world state and
// clientbound Block Change / Set Slot packets.
//
// Usage: node tools/test_blocks.mjs [port]
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { VoxelServer } from '../src/core.mjs';
import { PacketReader, PacketWriter, PROTOCOL, parseFrames } from '../src/protocol.mjs';
import {
  writePosition, readPosition, writeSlot, blockStateId
} from '../src/inventory.mjs';
import { BLOCK } from '../src/world.mjs';

const PORT = Number(process.argv[2] || (30000 + Math.floor(Math.random() * 20000)));
const NAME = 'BlockTester';

function assert(ok, msg) {
  if (!ok) throw new Error(msg);
}

// --- tiny protocol client ---------------------------------------------------
class Client {
  constructor(port) {
    this.port = port;
    this.buf = Buffer.alloc(0);
    this.queue = [];
    this.waiters = [];
  }
  connect() {
    return new Promise((resolve, reject) => {
      this.socket = net.connect(this.port, '127.0.0.1', () => {
        this.send(new PacketWriter(0x00).varInt(PROTOCOL).string('127.0.0.1').u16(this.port).varInt(2));
        this.send(new PacketWriter(0x00).string(NAME));
        resolve();
      });
      this.socket.on('error', reject);
      this.socket.on('data', chunk => this.onData(chunk));
    });
  }
  onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    const { frames, rest } = parseFrames(this.buf);
    this.buf = rest;
    for (const f of frames) {
      const r = new PacketReader(f.payload);
      const id = r.varInt();
      const pkt = { id, reader: r, payload: f.payload };
      const wi = this.waiters.findIndex(w => w.id === id);
      if (wi >= 0) {
        const w = this.waiters.splice(wi, 1)[0];
        clearTimeout(w.timer);
        w.resolve(pkt);
      } else {
        this.queue.push(pkt);
      }
    }
  }
  send(writer) {
    this.socket.write(writer.build());
  }
  take(id) {
    const i = this.queue.findIndex(p => p.id === id);
    return i >= 0 ? this.queue.splice(i, 1)[0] : null;
  }
  waitFor(id, timeoutMs = 4000) {
    const found = this.take(id);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter(w => w !== waiter);
        reject(new Error(`timeout waiting for packet 0x${id.toString(16)}`));
      }, timeoutMs);
      const waiter = { id, resolve, reject, timer };
      this.waiters.push(waiter);
    });
  }
  close() {
    try { this.socket.destroy(); } catch (e) {}
  }
}

// --- packet parsers ---------------------------------------------------------
function parseBlockChange(pkt) {
  const r = new PacketReader(pkt.payload);
  r.varInt(); // packet id
  const pos = readPosition(r);
  const state = r.varInt();
  return { ...pos, state, blockId: state >> 4, meta: state & 0xf };
}
function parseSetSlot(pkt) {
  const r = new PacketReader(pkt.payload);
  r.varInt(); // packet id
  const window = r.u8();
  const slot = r.i16();
  const id = r.i16();
  let item = null;
  if (id >= 0) {
    const count = r.i8();
    const damage = r.i16();
    item = { id, count, damage };
  }
  return { window, slot, item };
}

// --- test -------------------------------------------------------------------
const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'voxelmc-blocks-'));
const server = new VoxelServer({
  port: PORT,
  host: '127.0.0.1',
  root: testRoot,
  log: (level, msg) => { if (level === 'error') console.error('[server]', msg); }
});
let client;

try {
  await server.start();
  const port = server.server.address().port;
  console.log('test server listening on', port);

  client = new Client(port);
  await client.connect();

  // Login sequence: Login Success (0x02), Join Game (0x01), then our inventory packets.
  const loginSuccess = await client.waitFor(0x02);
  assert(loginSuccess, 'missing login success');
  const joinGame = await client.waitFor(0x01);
  assert(joinGame, 'missing join game');
  const windowItems = await client.waitFor(0x30);
  assert(windowItems, 'missing window items (inventory initial sync)');
  const heldItem = await client.waitFor(0x09);
  assert(heldItem, 'missing held item change');
  console.log('login/inventory packets: 0x02, 0x01, 0x30, 0x09 OK');

  // Player state on the server.
  const p = [...server.players.values()].find(pl => pl.name === NAME);
  assert(p, 'player object missing on server');
  assert(p.inventory, 'player inventory missing');
  assert(p.inventory.slots[0].id === BLOCK.STONE, 'starter stone missing in slot 0');

  // Place a stone block on top of the seeded terrain at (1, 1).
  const groundY = server.world.surfaceY(1, 1);
  const targetY = groundY + 1;
  const place = new PacketWriter(0x08);
  writePosition(place, 1, groundY, 1);
  place.i8(1); // face +Y
  writeSlot(place, { id: BLOCK.STONE, count: 64, damage: 0 });
  place.f32(0.5).f32(1).f32(0.5); // cursor (unused)
  client.send(place);

  const placedChange = parseBlockChange(await client.waitFor(0x23));
  assert(placedChange.x === 1 && placedChange.y === targetY && placedChange.z === 1,
    'block change location mismatch: ' + JSON.stringify(placedChange));
  assert(placedChange.state === blockStateId(BLOCK.STONE, 0),
    'block change state mismatch: ' + JSON.stringify(placedChange));
  assert(server.world.getBlock(1, targetY, 1) === BLOCK.STONE, 'world not updated on place');
  console.log('placement OK: world(1,' + targetY + ',1)=stone, broadcast 0x23 state=' + placedChange.state);

  // Dig the same block (status 2 = finished digging).
  const dig = new PacketWriter(0x0a);
  dig.i8(2);
  writePosition(dig, 1, targetY, 1);
  dig.i8(1); // face
  client.send(dig);

  const dugChange = parseBlockChange(await client.waitFor(0x23));
  assert(dugChange.state === blockStateId(BLOCK.AIR, 0), 'dig block change should be air');
  assert(server.world.getBlock(1, targetY, 1) === BLOCK.AIR, 'world not updated on dig');
  console.log('digging OK: world(1,' + targetY + ',1)=air, broadcast 0x23 state=' + dugChange.state);

  // Drop: stone -> cobblestone (item 4). Wait briefly for Set Slot updates.
  await new Promise(r => setTimeout(r, 150));
  const slotPackets = [];
  while (true) {
    const pkt = client.take(0x2f);
    if (!pkt) break;
    slotPackets.push(parseSetSlot(pkt));
  }
  const gotDrop = slotPackets.some(s => s.window === 0 && s.item && s.item.id === 4);
  assert(gotDrop, 'no Set Slot packet carrying cobblestone drop: ' + JSON.stringify(slotPackets));
  console.log('inventory drop OK: Set Slot with cobblestone (item 4) observed');

  // /give should sync a real Set Slot packet instead of the old simulated reply.
  client.send(new PacketWriter(0x01).string('/give 264 3'));
  await new Promise(r => setTimeout(r, 150));
  const giveSlotPackets = [];
  while (true) {
    const pkt = client.take(0x2f);
    if (!pkt) break;
    giveSlotPackets.push(parseSetSlot(pkt));
  }
  assert(giveSlotPackets.some(s => s.item && s.item.id === 264), '/give diamond did not sync a slot');
  console.log('/give OK: Set Slot with diamond (item 264) observed');

  console.log('SMOKE TEST OK — placement, digging, broadcast, inventory all verified');
} finally {
  if (client) client.close();
  await server.stop();
  try { fs.rmSync(testRoot, { recursive: true, force: true }); } catch (e) {}
}
