// VoxelMC Dedicated Server Core — world generator, chunk encoder and world state.
// Terrain is deterministic for a given seed; block edits are kept separately so
// persistence only needs to store the seed + edits (see persistence.mjs).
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

// Tunable, saved with the world so terrain stays identical after a restart.
export const DEFAULT_TERRAIN = Object.freeze({
  amplitude: 3,   // maximum height deviation from `ground`
  scale: 24,      // value-noise lattice size in blocks
  octaves: 2,     // 2 = broad hills + small detail
  treeChance: 96, // 1/treeChance chance per suitable column
});

function mix32(n) {
  n = n | 0;
  n = Math.imul(n ^ (n >>> 16), 0x85ebca6b);
  n = Math.imul(n ^ (n >>> 13), 0xc2b2ae35);
  return (n ^ (n >>> 16)) >>> 0;
}

/** Stable 32-bit seed for strings and numbers (FNV-1a). */
export function seedToInt(seed) {
  if (Number.isFinite(seed)) return seed | 0;
  const s = String(seed == null ? 'voxelmc' : seed);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Deterministic hash of integer coordinates; salt separates ore/tree/noise layers. */
export function hash2D(seed, x, z, salt = 0) {
  const s = seedToInt(seed);
  const h = mix32(s ^ Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(z | 0, 0x165667b1) ^ Math.imul(salt | 0, 0x9e3779b9));
  return h >>> 0;
}

/** Smooth value noise in [0,1]. No Math.random, no clock — same seed always wins. */
export function valueNoise2D(seed, wx, wz, scale = 24) {
  const sc = Math.max(1, Number(scale) || 24);
  const fx = wx / sc, fz = wz / sc;
  const sx = Math.floor(fx), sz = Math.floor(fz);
  const tx = fx - sx, tz = fz - sz;
  const u = tx * tx * (3 - 2 * tx);
  const v = tz * tz * (3 - 2 * tz);
  const a = hash2D(seed, sx, sz, 11) / 0xffffffff;
  const b = hash2D(seed, sx + 1, sz, 11) / 0xffffffff;
  const c = hash2D(seed, sx, sz + 1, 11) / 0xffffffff;
  const d = hash2D(seed, sx + 1, sz + 1, 11) / 0xffffffff;
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

/** Top solid block Y for a world column. Deterministic from seed + coordinates. */
export function terrainHeight(seed, wx, wz, opts = {}) {
  const ground = Number(opts.ground) || 64;
  const amplitude = Math.max(0, Number(opts.amplitude) || 0);
  const scale = Number(opts.scale) || DEFAULT_TERRAIN.scale;
  const octaves = Math.max(1, Math.min(4, Number(opts.octaves) || 1));
  let sum = 0, amp = 1, freq = 1, norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += (valueNoise2D(seed, wx, wz, scale / freq) * 2 - 1) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  const h = Math.round(ground + (norm ? sum / norm : 0) * amplitude);
  return Math.max(1, Math.min(250, h));
}

export class Chunk {
  // Backwards compatible: new Chunk(cx, cz, ground, sea, seed, terrain)
  // also accepts new Chunk(cx, cz, { ground, sea, seed, terrain }).
  constructor(cx, cz, ground = 64, sea = 63, seed = 'voxelmc', terrain = {}) {
    if (ground && typeof ground === 'object') {
      const o = ground;
      ground = o.ground;
      sea = o.sea;
      seed = o.seed;
      terrain = o.terrain || {};
    }
    this.cx = cx | 0;
    this.cz = cz | 0;
    this.ground = Number(ground) || 64;
    this.sea = Number(sea) || 63;
    this.seed = seed == null ? 'voxelmc' : seed;
    this.terrain = { ...DEFAULT_TERRAIN, ...(terrain || {}) };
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
    const opts = { ground: this.ground, sea: this.sea, ...this.terrain };
    const seed = this.seed;
    const treeChance = Math.max(1, Number(opts.treeChance) || DEFAULT_TERRAIN.treeChance);
    for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) {
      const wx = this.cx * 16 + x, wz = this.cz * 16 + z;
      const top = terrainHeight(seed, wx, wz, opts);
      const beach = top <= this.sea;
      for (let y = 0; y <= top; y++) {
        let id = BLOCK.STONE;
        if (y === 0) id = BLOCK.BEDROCK;
        else if (y === top) id = beach ? BLOCK.SAND : BLOCK.GRASS;
        else if (y >= top - 3) id = beach ? BLOCK.SAND : BLOCK.DIRT;
        else if (y < 16 && hash2D(seed, wx * 31 + y, wz * 17, 21) % 71 === 0) id = BLOCK.COAL_ORE;
        else if (y < 48 && hash2D(seed, wx * 11 + y * 7, wz * 5, 22) % 97 === 0) id = BLOCK.IRON_ORE;
        else if (y < 32 && hash2D(seed, wx * 13 + y * 3, wz * 7, 23) % 211 === 0) id = BLOCK.GOLD_ORE;
        this.set(x, y, z, id);
      }
      // Water above submerged ground, seeded sand beaches at the shoreline.
      if (top < this.sea) {
        for (let y = top + 1; y <= this.sea; y++) this.set(x, y, z, BLOCK.WATER);
      }
      // Small seeded trees; trunk/canopy are kept inside the chunk (x,z 2..13).
      if (!beach && x >= 2 && x <= 13 && z >= 2 && z <= 13 && hash2D(seed, wx, wz, 31) % treeChance === 0) {
        const trunkTop = top + 4 + (hash2D(seed, wx, wz, 32) % 2);
        for (let y = top + 1; y <= trunkTop; y++) this.set(x, y, z, BLOCK.OAK_LOG);
        for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
          if (Math.abs(dx) + Math.abs(dz) > 3) continue;
          for (let dy = trunkTop - 1; dy <= trunkTop + 1; dy++) {
            if (x + dx >= 0 && x + dx < 16 && z + dz >= 0 && z + dz < 16) {
              if (this.get(x + dx, dy, z + dz) === BLOCK.AIR) this.set(x + dx, dy, z + dz, BLOCK.OAK_LEAVES);
            }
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
    out.fill(0, 4096, 4096 + 2048); // metadata
    out.fill(0, 4096 + 2048, 4096 + 2048 + 2048); // block light
    out.fill(0xff, 4096 + 2048 + 2048, 8192); // sky light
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
    this.seed = opts.seed == null ? 'voxelmc' : opts.seed;
    this.ground = Number(opts.ground) || 64;
    this.sea = Number(opts.sea) || 63;
    this.terrain = { ...DEFAULT_TERRAIN, ...(opts.terrain || {}) };
    this.time = Number.isFinite(opts.time) ? Math.floor(opts.time) : 0;
    this.chunks = new Map();
    this.edits = new Map();
  }
  key(cx, cz) { return cx + ',' + cz; }
  /** Change the generation seed; regenerated chunks use it, player edits are kept. */
  setSeed(seed, { keepEdits = true } = {}) {
    this.seed = seed == null ? 'voxelmc' : seed;
    this.chunks.clear();
    if (!keepEdits) this.edits.clear();
    return this;
  }
  chunk(cx, cz) {
    const k = this.key(cx, cz);
    if (!this.chunks.has(k)) this.chunks.set(k, new Chunk(cx, cz, this.ground, this.sea, this.seed, this.terrain));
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
  /** True for blocks an entity cannot pass through (air and water are passable). */
  isSolid(x, y, z) {
    const id = this.getBlock(x, y, z);
    return id !== BLOCK.AIR && id !== BLOCK.WATER;
  }
  /** Plain, JSON-safe world state. Edits are compact [x,y,z,id,meta] arrays. */
  snapshot() {
    return {
      version: 1,
      seed: this.seed,
      ground: this.ground,
      sea: this.sea,
      terrain: { ...this.terrain },
      time: this.time,
      edits: [...this.edits.values()].map(e => [e.x, e.y, e.z, e.id, e.meta || 0]),
    };
  }
  /** Restore a snapshot: regenerates terrain from its seed, then replays edits. */
  restore(snap, opts = {}) {
    if (!snap || typeof snap !== 'object') throw new Error('无效的世界存档');
    if (snap.seed != null && !opts.keepSeed) this.seed = snap.seed;
    if (Number.isFinite(snap.ground)) this.ground = snap.ground;
    if (Number.isFinite(snap.sea)) this.sea = snap.sea;
    if (snap.terrain && typeof snap.terrain === 'object') this.terrain = { ...DEFAULT_TERRAIN, ...snap.terrain };
    if (Number.isFinite(snap.time)) this.time = Math.floor(snap.time);
    this.chunks.clear();
    this.edits.clear();
    for (const e of snap.edits || []) {
      if (!Array.isArray(e) || e.length < 4) continue;
      this.setBlock(e[0] | 0, e[1] | 0, e[2] | 0, e[3] | 0, e[4] | 0);
    }
    return this;
  }
}
