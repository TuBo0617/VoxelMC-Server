#!/usr/bin/env node
'use strict';
// VoxelMC Dedicated Server Core 0.3beta-dev — self-written Java protocol server.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { VoxelServer } from '../src/core.mjs';

const VERSION = '0.3beta-dev';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_PATH = path.join(ROOT, 'voxel-server.json');
const PROPS_PATH = path.join(ROOT, 'server.properties');
const DEFAULTS = {
  port: 25565,
  host: '0.0.0.0',
  maxPlayers: 20,
  motd: 'VoxelMC Dedicated Server 0.3beta-dev',
  onlineMode: false,
  seed: 'voxelmc',
  ground: 64,
  logLevel: 'info'
};

function parseArgs(argv) {
  const o = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const n = argv[i + 1];
      if (n === undefined || n.startsWith('--')) o.flags[k] = true;
      else { o.flags[k] = n; i++; }
    } else o._.push(a);
  }
  return o;
}
function loadConfig() {
  try { return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) }; }
  catch (e) { return { ...DEFAULTS }; }
}
function saveConfig(cfg) { fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2) + '\n', 'utf8'); }
function readProps() {
  const m = {};
  if (!fs.existsSync(PROPS_PATH)) return m;
  for (const line of fs.readFileSync(PROPS_PATH, 'utf8').split(/\r?\n/)) {
    if (!line || /^\s*[#!]/.test(line)) continue;
    const i = line.indexOf('=');
    if (i > 0) m[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return m;
}
function writeProps(m) {
  const lines = ['# VoxelMC Dedicated Server Core'];
  for (const k of Object.keys(m)) lines.push(k + '=' + m[k]);
  fs.writeFileSync(PROPS_PATH, lines.join('\n') + '\n', 'utf8');
}
function ensure() {
  for (const d of ['mods', 'plugins', 'resourcepacks', 'world', 'logs']) fs.mkdirSync(path.join(ROOT, d), { recursive: true });
  if (!fs.existsSync(CONFIG_PATH)) saveConfig(DEFAULTS);
  if (!fs.existsSync(PROPS_PATH)) writeProps({
    'server-port': '25565',
    'motd': DEFAULTS.motd,
    'max-players': '20',
    'online-mode': 'false',
    'resource-pack': '',
    'resource-pack-sha1': '',
    'require-resource-pack': 'false'
  });
}
function sha1(file) { return crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex'); }
function log(level, msg) {
  const t = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  const tag = { info: '[INFO]', warn: '[WARN]', error: '[ERROR]', chat: '[CHAT]', debug: '[DEBUG]' }[level] || '[INFO]';
  if (level === 'debug' && process.env.VOXEL_DEBUG !== '1') return;
  console.log(`[${t}] ${tag} ${msg}`);
}
function help() {
  console.log(`VoxelMC Dedicated Server Core ${VERSION}
自研 Java 协议服务端 MVP（协议 47 / Minecraft Java 1.8.9）

用法：
  node bin/voxel-server.js start [选项]       启动服务器
  node bin/voxel-server.js init               初始化目录与配置
  node bin/voxel-server.js mod add <文件>     添加 VMC 风格模组（.mjs 或含 mod.json 的目录）
  node bin/voxel-server.js mod list           列出模组
  node bin/voxel-server.js resourcepack add <zip> [--url URL] [--require]
  node bin/voxel-server.js resourcepack list  列出资源包
  node bin/voxel-server.js set key=value      修改 server.properties
  node bin/voxel-server.js config set key=value
  node bin/voxel-server.js version

start 选项：
  --port 25565       Java TCP 端口
  --host 0.0.0.0     监听地址
  --max-players 20   最大人数
  --motd "..."       服务器 MOTD
  --online           开启在线模式（MVP 未接入 Mojang 会话服务，暂不建议使用）
  --seed voxelmc     世界种子
  --debug            显示调试日志

说明：
  这是自研核心，不再下载官方 server.jar。
  当前支持协议 47（MC 1.8.9），包含登录、状态页、聊天、命令、区块、世界、模组、资源包基础能力。
  “所有原版功能”尚未完全等价，属于后续迭代目标。
`);
}
async function start(flags, cfg) {
  const props = readProps();
  const opts = {
    root: ROOT,
    port: Number(flags.port || props['server-port'] || cfg.port || 25565),
    host: String(flags.host || cfg.host || '0.0.0.0'),
    maxPlayers: Number(flags['max-players'] || props['max-players'] || cfg.maxPlayers || 20),
    motd: String(flags.motd || props.motd || cfg.motd || DEFAULTS.motd),
    onlineMode: flags.online === true || String(props['online-mode'] ?? cfg.onlineMode) === 'true',
    seed: String(flags.seed || cfg.seed || 'voxelmc'),
    ground: Number(cfg.ground || 64),
    log
  };
  if (flags.debug) process.env.VOXEL_DEBUG = '1';
  if (props['resource-pack']) {
    opts.resourcePack = { url: props['resource-pack'], hash: props['resource-pack-sha1'] || '', require: props['require-resource-pack'] === 'true' };
  }
  const server = new VoxelServer(opts);
  await server.start();
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.on('line', async line => {
    const cmd = line.trim();
    if (!cmd) return;
    if (cmd === 'stop') { await server.stop(); rl.close(); process.exit(0); }
    else if (cmd === 'list') log('info', '在线玩家：' + [...server.players.values()].map(p => p.name).join(', '));
    else if (cmd === 'help') log('info', '控制台命令：stop / list / say <文本> / time <tick>');
    else if (cmd.startsWith('say ')) server.broadcast('§6[服务器] §f' + cmd.slice(4));
    else if (cmd.startsWith('time ')) { server.time = Number(cmd.slice(5)) || 1000; server.broadcastTime(); }
    else log('warn', '未知控制台命令：' + cmd);
  });
}
async function main() {
  const p = parseArgs(process.argv.slice(2));
  const cmd = p._[0] || 'help';
  ensure();
  const cfg = loadConfig();
  if (cmd === 'help' || p.flags.help) return help();
  if (cmd === 'version') return console.log('VoxelMC Dedicated Server Core ' + VERSION);
  if (cmd === 'init') { ensure(); return log('info', '已初始化自研核心目录'); }
  if (cmd === 'start') return start(p.flags, cfg);
  if (cmd === 'set') {
    const kv = p._.slice(1).join(' ').split('=');
    if (kv.length < 2) throw new Error('用法：set key=value');
    const m = readProps(); m[kv[0].trim()] = kv.slice(1).join('=').trim(); writeProps(m);
    return log('info', 'server.properties：' + kv[0].trim() + '=' + m[kv[0].trim()]);
  }
  if (cmd === 'config') {
    const sub = p._[1];
    if (sub === 'get') return console.log(JSON.stringify(cfg, null, 2));
    if (sub === 'set') {
      const kv = p._.slice(2).join(' ').split('=');
      if (kv.length < 2) throw new Error('用法：config set key=value');
      let v = kv.slice(1).join('=').trim();
      if (/^-?\d+$/.test(v)) v = Number(v);
      else if (v === 'true' || v === 'false') v = v === 'true';
      cfg[kv[0].trim()] = v; saveConfig(cfg);
      return log('info', 'voxel-server.json：' + kv[0].trim() + '=' + JSON.stringify(v));
    }
    throw new Error('用法：config get | config set key=value');
  }
  if (cmd === 'mod') {
    const sub = p._[1];
    const dir = path.join(ROOT, 'mods');
    if (sub === 'add') {
      const src = path.resolve(p._[2] || '');
      if (!fs.existsSync(src)) throw new Error('文件不存在：' + src);
      const dest = path.join(dir, path.basename(src));
      fs.copyFileSync(src, dest);
      return log('info', '已添加模组：' + path.relative(ROOT, dest));
    }
    if (sub === 'list') {
      const items = fs.readdirSync(dir).filter(f => !f.startsWith('.'));
      console.log('mods/：' + (items.length ? '' : '空'));
      for (const f of items) console.log('  ' + f);
      return;
    }
    throw new Error('用法：mod add <文件> | mod list');
  }
  if (cmd === 'resourcepack') {
    const sub = p._[1];
    if (sub === 'add') {
      const src = path.resolve(p._[2] || '');
      if (!/\.zip$/i.test(src) || !fs.existsSync(src)) throw new Error('资源包必须是存在的 .zip 文件');
      const dest = path.join(ROOT, 'resourcepacks', path.basename(src));
      fs.copyFileSync(src, dest);
      const m = readProps();
      m['resource-pack-sha1'] = sha1(dest);
      if (p.flags.url) m['resource-pack'] = String(p.flags.url);
      if (p.flags.require) m['require-resource-pack'] = 'true';
      writeProps(m);
      return log('info', '已添加资源包：' + path.relative(ROOT, dest) + ' sha1=' + m['resource-pack-sha1']);
    }
    if (sub === 'list') {
      const items = fs.readdirSync(path.join(ROOT, 'resourcepacks')).filter(f => /\.zip$/i.test(f));
      console.log('resourcepacks/：' + (items.length ? '' : '空'));
      for (const f of items) console.log('  ' + f + '  sha1=' + sha1(path.join(ROOT, 'resourcepacks', f)));
      const m = readProps();
      console.log('resource-pack=' + (m['resource-pack'] || '(空)'));
      return;
    }
    throw new Error('用法：resourcepack add <zip> [--url URL] [--require] | resourcepack list');
  }
  throw new Error('未知命令：' + cmd);
}
main().catch(e => { console.error('[VoxelMC Core] 错误：' + (e && e.message || e)); process.exitCode = 1; });
