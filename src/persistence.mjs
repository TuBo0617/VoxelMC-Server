// VoxelMC Dedicated Server Core — simple, reliable JSON world persistence.
// Stores seed + terrain config + world time + block edits + players + entities.
// Terrain itself is regenerated from the seed, so saves stay small.
import fs from 'node:fs';
import path from 'node:path';

export const SAVE_VERSION = 1;

export function serializePlayer(p) {
  return {
    name: String(p && p.name != null ? p.name : ''),
    uuid: String(p && p.uuid != null ? p.uuid : ''),
    x: Number(p && p.x) || 0,
    y: Number(p && p.y) || 0,
    z: Number(p && p.z) || 0,
    yaw: Number(p && p.yaw) || 0,
    pitch: Number(p && p.pitch) || 0,
    onGround: !!(p && p.onGround),
  };
}

export class WorldPersistence {
  constructor({ dir = 'world', file = 'world.json', backup = true, log = () => {} } = {}) {
    this.dir = String(dir);
    this.file = String(file);
    this.backup = !!backup;
    this.log = typeof log === 'function' ? log : () => {};
    this.filePath = path.join(this.dir, this.file);
    this.backupPath = this.filePath + '.bak';
    this.tempPath = this.filePath + '.tmp';
  }

  exists() { return fs.existsSync(this.filePath); }

  readFile(file) {
    const raw = fs.readFileSync(file, 'utf8');
    let data;
    try { data = JSON.parse(raw); }
    catch (e) { throw new Error(`存档 JSON 解析失败（${path.basename(file)}）：${e.message}`); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('存档格式无效：根节点必须是对象');
    if (data.version != null && Number(data.version) > SAVE_VERSION) {
      throw new Error(`存档版本 ${data.version} 高于当前支持版本 ${SAVE_VERSION}`);
    }
    return data;
  }

  /** Load the save; returns null when none exists. Falls back to .bak on a corrupt main file. */
  load() {
    if (!this.exists()) {
      if (fs.existsSync(this.backupPath)) {
        try {
          const data = this.readFile(this.backupPath);
          this.log('warn', '主存档不存在，已从备份恢复世界');
          return data;
        } catch (e) { this.log('error', '备份存档也不可用：' + e.message); }
      }
      return null;
    }
    try {
      return this.readFile(this.filePath);
    } catch (e) {
      this.log('warn', '主存档读取失败：' + e.message);
      if (this.backup && fs.existsSync(this.backupPath)) {
        try {
          const data = this.readFile(this.backupPath);
          this.log('warn', '已从备份存档恢复世界');
          return data;
        } catch (e2) { this.log('error', '备份存档也不可用：' + e2.message); }
      }
      throw e;
    }
  }

  /** Atomic-ish save: fsync a temp file, rotate the old save to .bak, then rename. */
  save(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') throw new Error('存档数据必须是对象');
    const data = { ...snapshot, version: SAVE_VERSION, savedAt: new Date().toISOString() };
    const json = JSON.stringify(data, null, 2) + '\n';
    fs.mkdirSync(this.dir, { recursive: true });
    // Clean a stale temp file left behind by a crash.
    if (fs.existsSync(this.tempPath)) fs.rmSync(this.tempPath, { force: true });
    const fd = fs.openSync(this.tempPath, 'w');
    try {
      fs.writeFileSync(fd, json, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    try {
      if (fs.existsSync(this.backupPath)) fs.rmSync(this.backupPath, { force: true });
      if (fs.existsSync(this.filePath)) fs.renameSync(this.filePath, this.backupPath);
      fs.renameSync(this.tempPath, this.filePath);
    } catch (e) {
      // Put the previous save back if the swap failed.
      try {
        if (fs.existsSync(this.backupPath) && !fs.existsSync(this.filePath)) {
          fs.renameSync(this.backupPath, this.filePath);
        }
      } catch (ignore) {}
      throw e;
    }
    return { file: this.filePath, bytes: Buffer.byteLength(json), savedAt: data.savedAt };
  }

  /** Convenience: snapshot a World (+ optional players/entities) and save it. */
  saveWorld(world, extra = {}) {
    const base = world && typeof world.snapshot === 'function' ? world.snapshot() : (world || {});
    const data = { ...base };
    if (extra.time != null) data.time = extra.time;
    if (Array.isArray(extra.players)) data.players = extra.players.map(serializePlayer);
    if (extra.entities) {
      data.entities = typeof extra.entities.snapshot === 'function' ? extra.entities.snapshot() : extra.entities;
    } else if (extra.entityManager) {
      data.entities = extra.entityManager.snapshot();
    }
    return this.save(data);
  }

  /** Convenience: apply a snapshot to a World and (optionally) an EntityManager. */
  restoreWorld(world, snapshot, { entityManager = null } = {}) {
    if (!snapshot) return null;
    if (world && typeof world.restore === 'function') world.restore(snapshot);
    if (entityManager && snapshot.entities != null) entityManager.restore(snapshot.entities);
    return {
      players: Array.isArray(snapshot.players) ? snapshot.players : [],
      time: snapshot.time,
      savedAt: snapshot.savedAt || null,
    };
  }

  delete() {
    for (const f of [this.filePath, this.backupPath, this.tempPath]) {
      if (fs.existsSync(f)) fs.rmSync(f, { force: true });
    }
  }
}
