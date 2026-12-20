// VMC-style mod loader for VoxelMC Dedicated Server Core.
// Mods are small ES modules with a manifest (mod.json) and expose hooks:
//   export default { id, onLoad(api), onEnable(api), onTick(api, dt), onChat(api, player, text),
//                    onCommand(api, player, cmd, args), onPlayerJoin(api, player), onPlayerLeave(api, player) }
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export class ModLoader {
  constructor(root, api) {
    this.root = root;
    this.api = api;
    this.mods = [];
    this.commands = new Map();
  }
  async load() {
    const dir = path.join(this.root, 'mods');
    fs.mkdirSync(dir, { recursive: true });
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const e of entries) {
      let manifestPath = null;
      if (e.isDirectory()) {
        const p = path.join(dir, e.name, 'mod.json');
        if (fs.existsSync(p)) manifestPath = p;
        else {
          const p2 = path.join(dir, e.name, 'manifest.json');
          if (fs.existsSync(p2)) manifestPath = p2;
        }
      } else if (e.isFile() && /\.json$/i.test(e.name)) manifestPath = path.join(dir, e.name);
      if (!manifestPath) continue;
      try {
        const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        if (m.enabled === false) continue;
        const entry = m.entry || 'index.mjs';
        const base = path.dirname(manifestPath);
        const entryPath = path.resolve(base, entry);
        if (!fs.existsSync(entryPath)) {
          this.api.log('warn', '模组入口不存在：' + entryPath);
          continue;
        }
        const mod = (await import(pathToFileURL(entryPath).href)).default;
        if (!mod || typeof mod !== 'object') throw new Error('模组没有 default export 对象');
        const modApi = this.makeApi(m, mod);
        if (typeof mod.onLoad === 'function') await mod.onLoad(modApi);
        if (typeof mod.onEnable === 'function') await mod.onEnable(modApi);
        this.mods.push({ manifest: m, mod, api: modApi });
        this.api.log('info', `模组已加载：${m.name || m.id || path.basename(base)} ${m.version || ''}`.trim());
      } catch (err) {
        this.api.log('error', '模组加载失败 ' + manifestPath + '：' + (err && err.message ? err.message : String(err)));
      }
    }
  }
  makeApi(manifest, mod) {
    const loader = this;
    return {
      ...this.api,
      manifest,
      mod,
      registerCommand(name, desc, fn) {
        const key = String(name || '').replace(/^\//, '').toLowerCase();
        if (!key) return;
        loader.commands.set(key, { name: key, desc: desc || '', fn });
        loader.api.log('info', `模组命令已注册：/${key}`);
      }
    };
  }
  async tick(dt) {
    for (const m of this.mods) {
      try { if (typeof m.mod.onTick === 'function') await m.mod.onTick(m.api, dt); }
      catch (e) { this.api.log('error', '模组 tick 异常 ' + (m.manifest.id || '?') + '：' + e.message); }
    }
  }
  async chat(player, text) {
    for (const m of this.mods) {
      try { if (typeof m.mod.onChat === 'function') await m.mod.onChat(m.api, player, text); }
      catch (e) { this.api.log('error', '模组 chat 异常 ' + (m.manifest.id || '?') + '：' + e.message); }
    }
  }
  async command(player, cmd, args) {
    const c = this.commands.get(String(cmd || '').toLowerCase());
    if (!c) return false;
    try { await c.fn(this.api, player, args); }
    catch (e) { this.api.log('error', '模组命令异常 /' + cmd + '：' + e.message); }
    return true;
  }
  async join(player) {
    for (const m of this.mods) {
      try { if (typeof m.mod.onPlayerJoin === 'function') await m.mod.onPlayerJoin(m.api, player); }
      catch (e) { this.api.log('error', '模组 join 异常 ' + (m.manifest.id || '?') + '：' + e.message); }
    }
  }
  async leave(player) {
    for (const m of this.mods) {
      try { if (typeof m.mod.onPlayerLeave === 'function') await m.mod.onPlayerLeave(m.api, player); }
      catch (e) { this.api.log('error', '模组 leave 异常 ' + (m.manifest.id || '?') + '：' + e.message); }
    }
  }
  commandsList() {
    return [...this.commands.values()].map(c => ({ name: c.name, desc: c.desc }));
  }
}
