// VoxelMC Dedicated Server Core — lightweight entity model and AI API.
// No protocol sending here: managers emit events so core can decide what to
// broadcast. Packet helpers at the bottom are optional conveniences.
import { PacketWriter } from './protocol.mjs';
import { BLOCK, hash2D } from './world.mjs';

// Protocol 47 / MC 1.8.9 spawn-mob type ids.
export const ENTITY_TYPES = Object.freeze({
  PIG:      { key: 'PIG',      protocolId: 90, health: 10, speed: 0.14, hostile: false, category: 'passive' },
  SHEEP:    { key: 'SHEEP',    protocolId: 91, health: 8,  speed: 0.13, hostile: false, category: 'passive' },
  COW:      { key: 'COW',      protocolId: 92, health: 10, speed: 0.12, hostile: false, category: 'passive' },
  CHICKEN:  { key: 'CHICKEN',  protocolId: 93, health: 4,  speed: 0.16, hostile: false, category: 'passive' },
  ZOMBIE:   { key: 'ZOMBIE',   protocolId: 54, health: 20, speed: 0.17, hostile: true,  category: 'hostile' },
  SKELETON: { key: 'SKELETON', protocolId: 51, health: 20, speed: 0.16, hostile: true,  category: 'hostile' },
  SPIDER:   { key: 'SPIDER',   protocolId: 52, health: 16, speed: 0.20, hostile: true,  category: 'hostile' },
  CREEPER:  { key: 'CREEPER',  protocolId: 50, health: 20, speed: 0.15, hostile: true,  category: 'hostile' },
});

export function entityType(type) {
  const key = String(type || 'PIG').toUpperCase();
  return ENTITY_TYPES[key] || ENTITY_TYPES.PIG;
}

export class Entity {
  constructor(o = {}) {
    this.id = Number(o.id) || 1;
    this.type = entityType(o.type).key;
    this.x = Number(o.x) || 0;
    this.y = Number(o.y) || 0;
    this.z = Number(o.z) || 0;
    this.yaw = Number(o.yaw) || 0;
    this.pitch = Number(o.pitch) || 0;
    this.vx = Number(o.vx) || 0;
    this.vy = Number(o.vy) || 0;
    this.vz = Number(o.vz) || 0;
    this.onGround = !!o.onGround;
    this.health = Number.isFinite(o.health) ? o.health : this.typeInfo.health;
    this.maxHealth = Number.isFinite(o.maxHealth) ? o.maxHealth : this.typeInfo.health;
    this.age = Number(o.age) || 0;
    this.aiTimer = Number(o.aiTimer) || 0;
    this.meta = (o.meta && typeof o.meta === 'object') ? { ...o.meta } : {};
  }
  get typeInfo() { return entityType(this.type); }
  get alive() { return this.health > 0; }
  toJSON() {
    return {
      id: this.id, type: this.type, x: this.x, y: this.y, z: this.z,
      yaw: this.yaw, pitch: this.pitch, vx: this.vx, vy: this.vy, vz: this.vz,
      onGround: this.onGround, health: this.health, maxHealth: this.maxHealth,
      age: this.age, aiTimer: this.aiTimer, meta: { ...this.meta },
    };
  }
  static fromJSON(o) { return new Entity(o || {}); }
}

/** Default wandering AI: occasional direction changes, deterministic via manager RNG. */
export function wanderAI(e, mgr, dt) {
  if (!(e.aiTimer > 0)) {
    e.aiTimer = 1 + mgr.random() * 2;
    const angle = mgr.random() * Math.PI * 2;
    const speed = e.typeInfo.speed * (0.4 + mgr.random() * 0.6);
    e.vx = Math.cos(angle) * speed;
    e.vz = Math.sin(angle) * speed;
  }
  e.aiTimer -= dt;
}

/** Hostile AI: chase the nearest player within 12 blocks, otherwise wander. */
export function hostileWanderAI(e, mgr, dt, context = {}) {
  const players = Array.isArray(context.players) ? context.players : [];
  let target = null, best = 12 * 12;
  for (const p of players) {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) continue;
    const dx = p.x - e.x, dz = p.z - e.z;
    const d2 = dx * dx + dz * dz;
    if (d2 < best) { best = d2; target = p; }
  }
  if (target) {
    const d = Math.sqrt(best) || 1;
    e.vx = (target.x - e.x) / d * e.typeInfo.speed * 1.5;
    e.vz = (target.z - e.z) / d * e.typeInfo.speed * 1.5;
    e.aiTimer = 0;
  } else wanderAI(e, mgr, dt);
}

export class EntityManager {
  constructor({ world = null, seed = null, entities = [], nextId = 1, ai = {}, log = () => {} } = {}) {
    this.world = world;
    this.seed = seed == null ? (world && world.seed != null ? world.seed : 'voxelmc') : seed;
    this.rngState = (hash2D(this.seed, 0x5eed, 1) || 1) | 0;
    this.entities = new Map();
    this.nextId = Math.max(1, Number(nextId) || 1);
    this.ai = new Map(Object.entries(ai || {}));
    this.overrides = new Map();
    this.hooks = { spawn: [], despawn: [], move: [] };
    this.ticks = 0;
    this.log = log;
    if (Array.isArray(entities) && entities.length) this.restore(entities);
  }
  /** Deterministic mulberry32 PRNG; its state is included in snapshots. */
  random() {
    this.rngState = (this.rngState + 0x6d2b79f5) | 0;
    let t = this.rngState;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  registerAI(type, fn) { this.ai.set(String(type).toUpperCase(), fn); return this; }
  setAI(entity, fn) {
    const id = typeof entity === 'number' ? entity : entity && entity.id;
    if (id == null) return this;
    if (typeof fn === 'function') this.overrides.set(id, fn);
    else this.overrides.delete(id);
    return this;
  }
  on(event, fn) {
    if (this.hooks[event] && typeof fn === 'function') this.hooks[event].push(fn);
    return this;
  }
  emit(event, entity) {
    for (const fn of this.hooks[event] || []) {
      try { fn(entity, this); } catch (e) { this.log('warn', '实体事件处理失败：' + e.message); }
    }
  }
  spawn(type, x = 0.5, y = null, z = 0.5, opts = {}) {
    const info = entityType(type);
    const px = Number.isFinite(Number(x)) ? Number(x) : 0.5;
    const pz = Number.isFinite(Number(z)) ? Number(z) : 0.5;
    // null/undefined/'' mean "put it on the ground"; Number(null) would be 0.
    let py = (y == null || y === '') ? NaN : Number(y);
    if (!Number.isFinite(py)) {
      py = (this.world && typeof this.world.surfaceY === 'function')
        ? this.world.surfaceY(Math.floor(px), Math.floor(pz)) + 1
        : 64;
    }
    const e = new Entity({
      id: Number.isFinite(Number(opts.id)) ? Number(opts.id) : this.nextId,
      type: info.key, x: px, y: py, z: pz,
      yaw: opts.yaw || 0, pitch: opts.pitch || 0,
      health: opts.health, maxHealth: opts.maxHealth,
      meta: opts.meta,
    });
    this.entities.set(e.id, e);
    this.nextId = Math.max(this.nextId, e.id + 1);
    this.emit('spawn', e);
    return e;
  }
  /** Deterministic starter animals around spawn; uses the seeded RNG. */
  spawnDefault(count = 8, radius = 6, types = ['PIG', 'COW', 'SHEEP', 'CHICKEN']) {
    const spawned = [];
    for (let i = 0; i < Math.max(0, count); i++) {
      const angle = this.random() * Math.PI * 2;
      const dist = 3 + this.random() * radius;
      const x = Math.floor(Math.cos(angle) * dist) + 0.5;
      const z = Math.floor(Math.sin(angle) * dist) + 0.5;
      const type = types[Math.floor(this.random() * types.length)] || 'PIG';
      spawned.push(this.spawn(type, x, null, z));
    }
    return spawned;
  }
  get(id) { return this.entities.get(Number(id)) || null; }
  list() { return [...this.entities.values()]; }
  count(type) {
    if (type == null) return this.entities.size;
    const key = String(type).toUpperCase();
    return this.list().reduce((n, e) => n + (e.type === key ? 1 : 0), 0);
  }
  find(predicate) { return this.list().find(predicate) || null; }
  despawn(entity) {
    const id = typeof entity === 'number' ? entity : entity && entity.id;
    const e = this.entities.get(Number(id));
    if (!e) return false;
    this.entities.delete(e.id);
    this.overrides.delete(e.id);
    this.emit('despawn', e);
    return true;
  }
  clear() { for (const e of this.list()) this.despawn(e); }
  collides(e, x, y, z) {
    if (!this.world || typeof this.world.isSolid !== 'function') return false;
    for (let bx = Math.floor(x - 0.3); bx <= Math.floor(x + 0.3); bx++) {
      for (let bz = Math.floor(z - 0.3); bz <= Math.floor(z + 0.3); bz++) {
        for (let by = Math.floor(y); by <= Math.floor(y + 1.7); by++) {
          if (this.world.isSolid(bx, by, bz)) return true;
        }
      }
    }
    return false;
  }
  /** Move with simple axis-separated block collision and gravity. */
  move(e, dx, dy, dz) {
    const ox = e.x, oy = e.y, oz = e.z;
    if (!this.collides(e, e.x + dx, e.y, e.z)) e.x += dx; else e.vx = 0;
    if (!this.collides(e, e.x, e.y, e.z + dz)) e.z += dz; else e.vz = 0;
    if (!this.collides(e, e.x, e.y + dy, e.z)) e.y += dy;
    else {
      if (dy < 0) {
        e.onGround = true;
        e.y = Math.floor(e.y) + 1; // rest exactly on top of the solid block
      }
      e.vy = 0;
    }
    if (e.y < 0) {
      e.y = (this.world && typeof this.world.surfaceY === 'function')
        ? this.world.surfaceY(Math.floor(e.x), Math.floor(e.z)) + 1 : 64;
      e.vy = 0;
      e.onGround = true;
    }
    if (e.x !== ox || e.y !== oy || e.z !== oz) this.emit('move', e);
    return e;
  }
  /** Advance every entity by dt seconds; context may contain { players: [...] }. */
  update(dt = 0.05, context = {}) {
    const step = Math.max(0, Math.min(Number(dt) || 0, 1));
    this.ticks++;
    for (const e of this.entities.values()) {
      const fn = this.overrides.get(e.id) || this.ai.get(e.type)
        || (e.typeInfo.hostile ? hostileWanderAI : wanderAI);
      if (typeof fn === 'function') fn(e, this, step, context);
      e.age += step;
      e.vy = Math.max(-20, e.vy - 9.8 * step);
      this.move(e, e.vx * step, e.vy * step, e.vz * step);
    }
    return this;
  }
  tick(dt, context) { return this.update(dt, context); }
  snapshot() {
    return {
      version: 1,
      seed: this.seed,
      rngState: this.rngState,
      nextId: this.nextId,
      ticks: this.ticks,
      entities: this.list().map(e => e.toJSON()),
    };
  }
  restore(data) {
    const d = Array.isArray(data) ? { entities: data } : (data || {});
    this.entities.clear();
    this.overrides.clear();
    for (const raw of d.entities || []) {
      const e = Entity.fromJSON(raw);
      if (e.id > 0) this.entities.set(e.id, e);
    }
    this.nextId = Math.max(1, Number(d.nextId) || 0, ...[...this.entities.keys()].map(id => id + 1));
    if (Number.isFinite(d.rngState)) this.rngState = d.rngState | 0;
    if (Number.isFinite(d.ticks)) this.ticks = d.ticks;
    if (d.seed != null) this.seed = d.seed;
    return this;
  }
}

// ---- Optional protocol 47 helpers (core may use these or build its own) ----

/** Spawn Mob (clientbound 0x0F), including the 0xFF metadata terminator. */
export function spawnMobPacket(e) {
  const yaw = Math.round(((e.yaw % 360) / 360) * 256) & 0xff;
  const pitch = Math.round(((e.pitch % 360) / 360) * 256) & 0xff;
  const p = new PacketWriter(0x0f);
  p.varInt(e.id).u8(e.typeInfo.protocolId)
    .i32(Math.floor(e.x * 32)).i32(Math.floor(e.y * 32)).i32(Math.floor(e.z * 32))
    .i8(yaw).i8(pitch).i8(yaw)
    .i16(Math.max(-32768, Math.min(32767, Math.round(e.vx * 32000))))
    .i16(Math.max(-32768, Math.min(32767, Math.round(e.vy * 32000))))
    .i16(Math.max(-32768, Math.min(32767, Math.round(e.vz * 32000))))
    .u8(0xff);
  return p.build();
}

/** Destroy Entities (clientbound 0x13); accepts entities or numeric ids. */
export function destroyEntitiesPacket(entities) {
  const list = Array.isArray(entities) ? entities : [entities];
  const p = new PacketWriter(0x13).varInt(list.length);
  for (const e of list) p.varInt(typeof e === 'number' ? e : e.id);
  return p.build();
}

/** Entity Teleport (clientbound 0x18) — full position, safe for long moves. */
export function entityTeleportPacket(e) {
  const yaw = Math.round(((e.yaw % 360) / 360) * 256) & 0xff;
  const pitch = Math.round(((e.pitch % 360) / 360) * 256) & 0xff;
  return new PacketWriter(0x18)
    .varInt(e.id)
    .i32(Math.floor(e.x * 32)).i32(Math.floor(e.y * 32)).i32(Math.floor(e.z * 32))
    .i8(yaw).i8(pitch).bool(e.onGround)
    .build();
}

export { BLOCK };
