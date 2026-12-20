// World-layer verification: seeded terrain, JSON persistence, entity model/AI.
// Run with: node tools/test_world.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { World, Chunk, BLOCK, terrainHeight, valueNoise2D, hash2D } from '../src/world.mjs';
import { WorldPersistence, SAVE_VERSION, serializePlayer } from '../src/persistence.mjs';
import {
  Entity, EntityManager, ENTITY_TYPES, hostileWanderAI,
  spawnMobPacket, destroyEntitiesPacket, entityTeleportPacket,
} from '../src/entities.mjs';
import { PacketReader, parseFrames } from '../src/protocol.mjs';

const tempDirs = [];
function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'voxelmc-world-'));
  tempDirs.push(d);
  return d;
}

function testTerrainDeterminism() {
  const a = new World({ seed: 'alpha', ground: 64, sea: 63 });
  const b = new World({ seed: 'alpha', ground: 64, sea: 63 });
  const c = new World({ seed: 'bravo', ground: 64, sea: 63 });
  assert.ok(a.chunk(0, 0).blocks.equals(b.chunk(0, 0).blocks), 'same seed must produce identical chunks');
  assert.ok(a.chunk(2, -1).blocks.equals(b.chunk(2, -1).blocks), 'same seed must produce identical distant chunks');
  assert.ok(!a.chunk(0, 0).blocks.equals(c.chunk(0, 0).blocks), 'different seeds must change terrain');
  assert.strictEqual(valueNoise2D('alpha', 7, 9, 24), valueNoise2D('alpha', 7, 9, 24));
  assert.strictEqual(hash2D('alpha', 3, 4, 1), hash2D('alpha', 3, 4, 1));
  const heights = [[0, 0], [5, 7], [-3, 2], [15, 31], [33, -17], [-40, 9]].map(([x, z]) => a.surfaceY(x, z));
  assert.ok(new Set(heights).size > 1, 'terrain must not be perfectly flat: ' + heights.join(','));
  for (const h of heights) assert.ok(h >= 1 && h <= 250, 'height in range: ' + h);
  // terrainHeight is a pure function of seed + coordinates + options
  assert.strictEqual(terrainHeight('alpha', 12, 34, { ground: 64 }), terrainHeight('alpha', 12, 34, { ground: 64 }));
  assert.notStrictEqual(terrainHeight('alpha', 12, 34, { ground: 64, amplitude: 6 }), terrainHeight('alpha', 12, 34, { ground: 64, amplitude: 0 }));
}

function testSeedConfigAndRegeneration() {
  const w = new World({ seed: 'alpha', ground: 64, terrain: { amplitude: 4, scale: 16 } });
  assert.strictEqual(w.terrain.amplitude, 4);
  assert.strictEqual(w.terrain.scale, 16);
  const before = Buffer.from(w.chunk(0, 0).blocks);
  w.setSeed('bravo');
  assert.ok(!before.equals(w.chunk(0, 0).blocks), 'setSeed must regenerate chunks');
  w.setBlock(1, 70, 1, BLOCK.DIAMOND_ORE);
  assert.strictEqual(w.getBlock(1, 70, 1), BLOCK.DIAMOND_ORE);
  w.setSeed('charlie', { keepEdits: false });
  assert.strictEqual(w.edits.size, 0);
  assert.notStrictEqual(w.getBlock(1, 70, 1), BLOCK.DIAMOND_ORE);
  // Chunk still supports the old positional constructor.
  const legacy = new Chunk(0, 0, 64, 63, 'alpha');
  assert.ok(legacy.blocks.equals(new Chunk(0, 0, 64, 63, 'alpha').blocks));
  assert.strictEqual(legacy.packet(0, 0).length > 0, true);
}

function testPersistenceRoundTrip() {
  const store = new WorldPersistence({ dir: tmp(), file: 'world.json' });
  const w = new World({ seed: 'roundtrip', ground: 64, terrain: { amplitude: 4 } });
  w.setBlock(3, 70, 4, BLOCK.DIAMOND_ORE, 1);
  w.setBlock(-2, 65, -5, BLOCK.STONE);
  w.time = 12345;
  const em = new EntityManager({ world: w, seed: w.seed });
  const cow = em.spawn('COW', 4.5, null, 5.5);
  const zombie = em.spawn('ZOMBIE', 10.5, null, 10.5);
  const players = [{ name: 'Tester', uuid: 'u-1', x: 1.5, y: 66, z: 2.5, yaw: 90, pitch: 0, onGround: true }];
  assert.strictEqual('socket' in serializePlayer({ ...players[0], socket: {} }), false, 'socket must never be serialized');

  const info = store.saveWorld(w, { time: w.time, players, entityManager: em });
  assert.ok(fs.existsSync(info.file));
  assert.ok(info.bytes > 0);
  assert.ok(!fs.existsSync(store.tempPath), 'temp file must be cleaned up');
  const loaded = store.load();
  assert.strictEqual(loaded.version, SAVE_VERSION);
  assert.strictEqual(loaded.seed, 'roundtrip');
  assert.strictEqual(loaded.time, 12345);
  assert.strictEqual(loaded.terrain.amplitude, 4);
  assert.strictEqual(loaded.edits.length, 2);
  assert.strictEqual(loaded.players[0].name, 'Tester');

  const w2 = new World();
  const em2 = new EntityManager({ world: w2 });
  const restored = store.restoreWorld(w2, loaded, { entityManager: em2 });
  assert.strictEqual(w2.seed, 'roundtrip');
  assert.strictEqual(w2.time, 12345);
  assert.strictEqual(w2.getBlock(3, 70, 4), BLOCK.DIAMOND_ORE);
  assert.strictEqual(w2.getBlock(-2, 65, -5), BLOCK.STONE);
  assert.strictEqual(w2.surfaceY(3, 4), w.surfaceY(3, 4), 'terrain regenerated from seed');
  assert.strictEqual(restored.players[0].uuid, 'u-1');
  assert.strictEqual(em2.count(), 2);
  assert.strictEqual(em2.get(cow.id).type, 'COW');
  assert.deepStrictEqual(em2.get(zombie.id).toJSON(), zombie.toJSON());
  assert.strictEqual(em2.snapshot().rngState, em.snapshot().rngState);

  // Rotation: a second save keeps the previous one as .bak.
  store.saveWorld(w, { time: 999, entityManager: em });
  assert.ok(fs.existsSync(store.backupPath));
  assert.strictEqual(store.load().time, 999);
  assert.strictEqual(store.readFile(store.backupPath).time, 12345);
}

function testCorruptSaveFallback() {
  const store = new WorldPersistence({ dir: tmp(), file: 'world.json' });
  store.save({ seed: 'first', time: 111 });
  store.save({ seed: 'second', time: 222 });
  fs.writeFileSync(store.filePath, '{ broken json', 'utf8');
  const data = store.load();
  assert.strictEqual(data.seed, 'first', 'fallback to .bak when main save is corrupt');
  assert.strictEqual(data.time, 111);
  store.delete();
  assert.strictEqual(store.exists(), false);
}

function testEntitySpawnMoveAndAI() {
  const w = new World({ seed: 'entities' });
  const em = new EntityManager({ world: w, seed: w.seed });
  const events = { spawn: [], despawn: [], move: [] };
  em.on('spawn', e => events.spawn.push(e.id));
  em.on('despawn', e => events.despawn.push(e.id));
  em.on('move', e => events.move.push(e.id));

  const pig = em.spawn('PIG', 0.5, null, 0.5);
  assert.strictEqual(pig.type, 'PIG');
  assert.strictEqual(pig.health, ENTITY_TYPES.PIG.health);
  assert.ok(pig.y > w.surfaceY(0, 0), 'spawned above the surface');
  assert.strictEqual(events.spawn.length, 1);

  let aiCalls = 0;
  em.registerAI('PIG', (e, mgr, dt) => { aiCalls++; e.vx = 0.5; e.vz = 0; });
  const x0 = pig.x;
  em.update(0.1);
  assert.ok(aiCalls >= 1, 'registered AI must be called');
  assert.ok(pig.x > x0, 'AI velocity must move the entity');
  assert.ok(events.move.length >= 1, 'move event must fire');
  for (let i = 0; i < 60; i++) em.update(0.05);
  assert.ok(pig.y >= w.surfaceY(Math.floor(pig.x), Math.floor(pig.z)), 'gravity settles on the surface');

  const zombie = em.spawn('ZOMBIE', 0.5, null, 0.5);
  em.setAI(zombie, (e, mgr, dt, ctx) => hostileWanderAI(e, mgr, dt, ctx));
  em.update(0.1, { players: [{ x: 2.5, y: 66, z: 0.5 }] });
  assert.ok(zombie.vx > 0, 'hostile AI must chase the nearest player');

  const snap = em.snapshot();
  const em2 = new EntityManager({ world: w });
  em2.restore(snap);
  assert.strictEqual(em2.count(), 2);
  assert.strictEqual(em2.get(zombie.id).type, 'ZOMBIE');
  assert.strictEqual(em2.snapshot().rngState, snap.rngState);

  assert.strictEqual(em.despawn(pig.id), true);
  assert.strictEqual(em.count(), 1);
  assert.strictEqual(events.despawn.length, 1);
  assert.strictEqual(em.despawn(pig.id), false);
  em.clear();
  assert.strictEqual(em.count(), 0);
}

function testDeterministicDefaultSpawns() {
  const a = new EntityManager({ world: new World({ seed: 'spawnseed' }), seed: 'spawnseed' });
  const b = new EntityManager({ world: new World({ seed: 'spawnseed' }), seed: 'spawnseed' });
  const c = new EntityManager({ world: new World({ seed: 'otherseed' }), seed: 'otherseed' });
  a.spawnDefault(6);
  b.spawnDefault(6);
  c.spawnDefault(6);
  const dump = mgr => mgr.list().map(e => e.toJSON());
  assert.deepStrictEqual(dump(a), dump(b), 'same seed -> same starter animals');
  assert.notDeepStrictEqual(dump(a), dump(c), 'different seed -> different starter animals');
}

function testPacketHelpers() {
  const e = new Entity({ id: 7, type: 'ZOMBIE', x: 1.5, y: 65.25, z: -2.75, yaw: 90, pitch: 0 });
  const frames = parseFrames(spawnMobPacket(e)).frames;
  assert.strictEqual(frames.length, 1);
  let r = new PacketReader(frames[0].payload);
  assert.strictEqual(r.varInt(), 0x0f, 'spawn mob packet id');
  assert.strictEqual(r.varInt(), 7);
  assert.strictEqual(r.u8(), ENTITY_TYPES.ZOMBIE.protocolId);
  assert.strictEqual(r.i32(), Math.floor(e.x * 32));
  assert.strictEqual(r.i32(), Math.floor(e.y * 32));
  assert.strictEqual(r.i32(), Math.floor(e.z * 32));
  assert.strictEqual(r.i8(), 64, 'yaw 90 -> 64 byte units');
  assert.strictEqual(r.i8(), 0);
  assert.strictEqual(r.i8(), 64);

  r = new PacketReader(parseFrames(destroyEntitiesPacket([e, 9])).frames[0].payload);
  assert.strictEqual(r.varInt(), 0x13, 'destroy entities packet id');
  assert.strictEqual(r.varInt(), 2);
  assert.strictEqual(r.varInt(), 7);
  assert.strictEqual(r.varInt(), 9);

  r = new PacketReader(parseFrames(entityTeleportPacket(e)).frames[0].payload);
  assert.strictEqual(r.varInt(), 0x18, 'entity teleport packet id');
  assert.strictEqual(r.varInt(), 7);
  assert.strictEqual(r.i32(), 48);
}

const tests = [
  ['seeded terrain is deterministic and configurable', testTerrainDeterminism],
  ['seed changes regenerate chunks; edits are explicit', testSeedConfigAndRegeneration],
  ['world/players/entities survive a save + restore round trip', testPersistenceRoundTrip],
  ['corrupt save falls back to backup', testCorruptSaveFallback],
  ['entity spawning, movement, AI and events', testEntitySpawnMoveAndAI],
  ['default spawns are seed-deterministic', testDeterministicDefaultSpawns],
  ['protocol 47 entity packet helpers', testPacketHelpers],
];

let failed = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log('ok   - ' + name); }
  catch (e) { failed++; console.error('FAIL - ' + name + '\n' + (e && e.stack || e)); }
}
for (const d of tempDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} }
if (failed) {
  console.error(`\n${failed}/${tests.length} tests failed`);
  process.exitCode = 1;
} else {
  console.log(`\nAll ${tests.length} world-layer tests passed.`);
}
