// Smoke test for the VoxelMC Web Client WebSocket Gateway.
// Uses Node's built-in WebSocket client (Node 22+) and no external packages.
// Run: node tools/test_gateway.mjs
import assert from 'node:assert/strict';
import { VoxelGateway, STATE_LIST, BIOME_LIST } from '../src/gateway.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

function parseChunkFrame(buf) {
  let p = 0;
  const type = buf[p++];
  const cx = buf.readInt32LE(p); p += 4;
  const cz = buf.readInt32LE(p); p += 4;
  const n = buf[p++];
  const palettes = [];
  for (let s = 0; s < n; s++) {
    const len = buf.readUInt16LE(p); p += 2;
    const pal = [];
    for (let i = 0; i < len; i++) { pal.push(buf.readUInt16LE(p)); p += 2; }
    if (len > 1) p += 4096;
    const flags = buf[p++];
    if (flags & 1) p += 2048;
    if (flags & 2) p += 2048;
    palettes.push(pal);
  }
  return { type, cx, cz, n, palettes, biomeBytes: buf.length - p };
}

const gateway = new VoxelGateway({
  port: 0,
  host: '127.0.0.1',
  log: () => {},
});
await gateway.start();
const url = `ws://127.0.0.1:${gateway.port}`;
console.log('gateway listening at', url);

const ws = new WebSocket(url);
ws.binaryType = 'arraybuffer';
const json = [];
const binary = [];
ws.onmessage = e => {
  if (typeof e.data === 'string') json.push(JSON.parse(e.data));
  else binary.push(Buffer.from(e.data));
};
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = () => reject(new Error('WebSocket handshake failed'));
  setTimeout(() => reject(new Error('WebSocket handshake timeout')), 5000).unref();
});

ws.send(JSON.stringify({
  t: 'hello', name: 'GatewayTester', version: 1, proto: 1,
  room: undefined, rd: 3, auth: 'offline', pack: 'ask', serverType: 'voxel',
}));
await sleep(1200);

const has = t => json.find(m => m.t === t);
assert.ok(has('states'), 'missing states message');
assert.deepEqual(has('states').list, STATE_LIST, 'states table mismatch');
assert.equal(STATE_LIST[0], 'air');
assert.equal(STATE_LIST[1], 'stone');
assert.ok(has('biomes'), 'missing biomes message');
assert.deepEqual(has('biomes').list, BIOME_LIST, 'biomes table mismatch');
assert.ok(has('login'), 'missing login message');
assert.equal(has('login').minY, 0, 'login minY must be 0 for this MVP');
assert.ok(Number.isInteger(has('login').eid), 'login eid must be an integer');
assert.ok(has('pos'), 'missing pos message');
assert.ok(Math.abs(has('pos').x - 0.5) < 0.001, 'pos x mismatch');
assert.ok(has('pos').y > 0, 'pos y mismatch');
assert.ok(has('time'), 'missing time message');
assert.ok(Number.isFinite(has('time').day), 'time.day must be finite');
assert.ok(has('players'), 'missing players message');
assert.ok(has('chat'), 'missing welcome chat message');
assert.ok(binary.length >= 1, 'no binary chunk frames received');
const chunks = binary.map(parseChunkFrame);
assert.ok(chunks.some(c => c.cx === 0 && c.cz === 0), 'spawn chunk (0,0) not sent');
assert.ok(chunks.every(c => c.type === 1 && Math.abs(c.cx) <= 3 && Math.abs(c.cz) <= 3), 'unexpected chunk frame');
const chunk = chunks.find(c => c.cx === 0 && c.cz === 0);
assert.equal(chunk.n, 5, 'chunk section count mismatch');
assert.equal(chunk.biomeBytes, 256, 'chunk biome bytes mismatch');
assert.ok(chunk.palettes[0].includes(1), 'stone block id missing from chunk palette');
console.log('handshake + states/biomes/login/pos/time/chat/chunk OK');

// Chat -> core.broadcast -> translated chat message back to every gateway client.
ws.send(JSON.stringify({ t: 'chat', text: 'gateway smoke test' }));
await sleep(300);
assert.ok(
  json.some(m => m.t === 'chat' && String(m.text).includes('gateway smoke test')),
  'chat message was not echoed back'
);
// A built-in core command must work through the same virtual socket.
ws.send(JSON.stringify({ t: 'chat', text: '/list' }));
await sleep(300);
assert.ok(json.some(m => m.t === 'chat' && String(m.text).includes('在线玩家')), '/list command did not reply');
console.log('chat + core command OK');

// Position updates must be accepted without producing an error message.
ws.send(JSON.stringify({ t: 'tick', pos: [1.5, 66, 2.5, 90, 0, true], keys: {} }));
await sleep(300);
assert.ok(!json.some(m => m.t === 'error'), 'unexpected error message after tick');
console.log('player position OK');

ws.close();
await sleep(200);
assert.equal(gateway.clients.size, 0, 'client was not cleaned up on close');
await gateway.stop();
console.log('GATEWAY SMOKE TEST OK');
