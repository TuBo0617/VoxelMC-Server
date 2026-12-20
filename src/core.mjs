// VoxelMC Dedicated Server Core — self-written Minecraft Java protocol server (protocol 47 MVP).
import net from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PROTOCOL, PacketReader, PacketWriter, parseFrames, uuidFromName, writeVarInt } from './protocol.mjs';
import { World, BLOCK } from './world.mjs';
import { WorldPersistence } from './persistence.mjs';
import { EntityManager, spawnMobPacket, destroyEntitiesPacket, entityTeleportPacket } from './entities.mjs';
import { ModLoader } from './modloader.mjs';
import {
  createStarterInventory, readSlot, readPosition,
  windowItemsPacket, setSlotPacket, heldItemPacket, blockChangePacket,
  dropForBlock, PLACEABLE, HOTBAR_SIZE, itemIdFromName
} from './inventory.mjs';

const COLORS = ['§c', '§a', '§e', '§b', '§d', '§6'];
const HC = s => String(s).replace(/§./g, '');
// Face -> neighbour offset (0 -Y, 1 +Y, 2 -Z, 3 +Z, 4 -X, 5 +X).
const FACE_OFFSETS = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]];

export class VoxelServer {
  constructor(opts = {}) {
    this.opts = opts;
    this.root = opts.root || process.cwd();
    this.port = Number(opts.port || 25565);
    this.host = opts.host || '0.0.0.0';
    this.maxPlayers = Number(opts.maxPlayers || 20);
    this.motd = opts.motd || 'VoxelMC Dedicated Server 0.2beta-dev';
    this.onlineMode = !!opts.onlineMode;
    this.seed = String(opts.seed == null ? 'voxelmc' : opts.seed);
    this.world = new World({
      ...(opts.world || {}),
      seed: this.seed,
      ground: opts.ground == null ? (opts.world && opts.world.ground) : opts.ground
    });
    this.persistence = new WorldPersistence({
      dir: path.join(this.root, 'world'),
      file: 'world.json',
      log: (level, msg) => this.log(level, msg)
    });
    this.entities = new EntityManager({
      world: this.world,
      seed: this.seed,
      log: (level, msg) => this.log(level, msg)
    });
    this.saved = null;
    this.savedPlayers = new Map();
    try {
      this.saved = this.persistence.load();
      if (this.saved) {
        const restored = this.persistence.restoreWorld(this.world, this.saved, { entityManager: this.entities });
        for (const sp of restored.players || []) if (sp && sp.name) this.savedPlayers.set(sp.name, sp);
        this.time = Number.isFinite(restored.time) ? Math.floor(restored.time) : 1000;
        this.world.time = this.time;
      }
    } catch (e) {
      this.log('warn', '存档读取失败，使用新世界：' + e.message);
    }
    if (!this.saved) {
      this.time = 1000;
      this.entities.spawnDefault(8, 6);
    }
    this.entities.on('spawn', e => this.broadcastRaw(spawnMobPacket(e)));
    this.entities.on('despawn', e => this.broadcastRaw(destroyEntitiesPacket(e)));
    this.entities.on('move', e => this.broadcastRaw(entityTeleportPacket(e)));
    this.saveTicks = 0;
    this.players = new Map();
    this.clients = new Set();
    this.server = null;
    this.startedAt = Date.now();
    this.tickTimer = null;
    this.nextEid = 1;
    this.resourcePack = opts.resourcePack || null;
    this.log = opts.log || (() => {});
    this.commands = new Map();
    this.modLoader = new ModLoader(this.root, this.makeApi());
    this.installBuiltinCommands();
  }
  makeApi() {
    return {
      log: (level, msg) => this.log(level, msg),
      broadcast: text => this.broadcast(text),
      players: () => [...this.players.values()].map(p => p.name),
      server: this,
      world: this.world,
      sendChat: (player, text) => this.chat(player, text),
      getBlock: (x, y, z) => this.world.getBlock(x, y, z),
      setBlock: (x, y, z, id, meta) => this.world.setBlock(x, y, z, id, meta),
      giveItem: (player, id, count = 1) => {
        if (!player || !player.inventory) return [];
        const changed = player.inventory.add(id, count);
        for (const slot of changed) this.sendSlot(player, slot);
        return changed;
      }
    };
  }
  installBuiltinCommands() {
    this.registerCommand('help', '列出命令', (_api, p) => {
      this.chat(p, '§e命令列表：');
      for (const [k, c] of this.commands) this.chat(p, '§7/' + k + ' §8- ' + c.desc);
      const modCommands = this.modLoader.commandsList();
      if (modCommands.length) {
        this.chat(p, '§e模组命令：');
        for (const c of modCommands) this.chat(p, '§7/' + c.name + ' §8- ' + c.desc);
      }
    });
    this.registerCommand('list', '在线玩家', (_api, p) => {
      const names = [...this.players.values()].map(x => x.name).join(', ') || '无';
      this.chat(p, `§a在线玩家 ${this.players.size}/${this.maxPlayers}：§f${names}`);
    });
    this.registerCommand('seed', '查看世界种子', (_api, p) => this.chat(p, '§a世界种子：§f' + this.seed));
    this.registerCommand('spawn', '回到出生点', (_api, p) => {
      this.teleport(p, 0.5, this.world.ground + 2, 0.5);
      this.chat(p, '§a已传送到出生点');
    });
    this.registerCommand('time', '设置时间 day|night|<tick>', (_api, p, args) => {
      const v = String(args[0] || '').toLowerCase();
      const n = v === 'night' ? 18000 : v === 'day' ? 1000 : Number(v);
      if (!Number.isFinite(n)) return this.chat(p, '§c用法：/time day|night|<tick>');
      this.time = Math.floor(n);
      this.broadcast(`§e时间已设为 ${this.time}`);
      this.broadcastTime();
    });
    this.registerCommand('give', '给予物品', (_api, p, args) => {
      const id = itemIdFromName(args[0]);
      const count = Math.max(1, Math.min(64, Number(args[1]) || 1));
      if (!id) return this.chat(p, '§c用法：/give <itemId|名称> [数量]');
      for (const slot of p.inventory.add(id, count)) this.sendSlot(p, slot);
      this.chat(p, `§a已给予：§f${id} ×${count}`);
    });
    this.registerCommand('say', '全体公告', (_api, p, args) => this.broadcast(`§6[${p.name}] §f${args.join(' ')}`));
    this.registerCommand('voxel', 'VoxelMC 核心信息', (_api, p) => {
      this.chat(p, '§bVoxelMC Dedicated Server Core §f0.2beta-dev');
      this.chat(p, '§7自研 Java 协议核心 · 协议 47 · 模组 / 命令 / 世界 / 资源包');
    });
  }
  registerCommand(name, desc, fn) {
    const key = String(name || '').replace(/^\//, '').toLowerCase();
    this.commands.set(key, { name: key, desc, fn });
  }
  async start() {
    await this.modLoader.load();
    this.log('info', this.saved ? `已读取存档：种子 ${this.seed}，实体 ${this.entities.count()} 个` : `新世界：种子 ${this.seed}，初始实体 ${this.entities.count()} 个`);
    this.server = net.createServer(socket => this.accept(socket));
    this.server.on('error', err => { this.log('error', '服务器监听失败：' + err.message); });
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.port, this.host, resolve);
    });
    this.log('info', `VoxelMC 自研核心已启动：${this.host}:${this.port}（协议 ${PROTOCOL}）`);
    this.log('info', `在线模式：${this.onlineMode ? '正版验证（MVP 未接入 Mojang 会话服务，建议先用离线模式）' : '离线模式'}`);
    this.log('info', `已加载模组：${this.modLoader.mods.length} 个；内置命令：${this.commands.size} 个`);
    this.tickTimer = setInterval(() => this.tick(), 50);
    return this;
  }
  async stop() {
    clearInterval(this.tickTimer);
    try {
      const info = this.saveWorld();
      this.log('info', `世界已保存：${info.file}（${(info.bytes / 1024).toFixed(1)} KB）`);
    } catch (e) {
      this.log('error', '世界保存失败：' + e.message);
    }
    for (const c of this.clients) try { c.destroy(); } catch (e) {}
    if (this.server) await new Promise(r => this.server.close(r));
    this.log('info', '服务器已停止');
  }
  accept(socket) {
    socket.setNoDelay(true);
    let buf = Buffer.alloc(0);
    let state = 'handshake';
    let player = null;
    socket.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      const { frames, rest } = parseFrames(buf);
      buf = rest;
      for (const f of frames) {
        try {
          const r = new PacketReader(f.payload);
          const id = r.varInt();
          if (state === 'handshake') this.onHandshake(socket, id, r, s => { state = s; });
          else if (state === 'status') this.onStatus(socket, id, r);
          else if (state === 'login') player = this.onLogin(socket, id, r, player, s => { state = s; });
          else if (state === 'play') this.onPlay(socket, id, r, player);
        } catch (e) {
          this.log('warn', '数据包解析失败：' + e.message);
          try { this.disconnect(socket, '§c数据包错误'); } catch (err) {}
        }
      }
    });
    socket.on('close', () => {
      this.clients.delete(socket);
      if (player) {
        this.players.delete(socket);
        this.broadcast(`§e${player.name} 离开了游戏`);
        this.modLoader.leave(player);
      }
    });
    socket.on('error', () => {});
  }
  onHandshake(socket, id, r, setState) {
    if (id !== 0x00) return this.disconnect(socket, 'handshake expected');
    const proto = r.varInt();
    const host = r.string(255);
    const port = r.u16();
    const next = r.varInt();
    if (proto !== PROTOCOL) return this.disconnect(socket, `§c不支持的协议版本 ${proto}（本核心支持 ${PROTOCOL} / MC 1.8.9）`);
    setState(next === 1 ? 'status' : next === 2 ? 'login' : 'closed');
    this.log('debug', `握手 ${host}:${port} next=${next}`);
  }
  onStatus(socket, id, r) {
    if (id === 0x00) {
      const json = JSON.stringify({
        version: { name: 'VoxelMC Core 1.8.9', protocol: PROTOCOL },
        players: { max: this.maxPlayers, online: this.players.size },
        description: { text: this.motd },
        favicon: ''
      });
      socket.write(new PacketWriter(0x00).string(json).build());
    } else if (id === 0x01) {
      const time = r.i64();
      socket.write(new PacketWriter(0x01).i64(time).build());
    }
  }
  onLogin(socket, id, r, player, setState) {
    if (id !== 0x00) return;
    const name = r.string(16).replace(/[^A-Za-z0-9_]/g, '').slice(0, 16) || 'Player';
    if (this.players.size >= this.maxPlayers) return this.disconnect(socket, '§c服务器已满');
    const p = {
      socket,
      name,
      uuid: uuidFromName(name),
      eid: this.nextEid++,
      x: 0.5, y: this.world.surfaceY(0, 0) + 2, z: 0.5,
      yaw: 0, pitch: 0, onGround: true,
      inventory: createStarterInventory(),
      joined: false
    };
    const saved = this.savedPlayers.get(name);
    if (saved) {
      p.x = Number(saved.x) || p.x;
      p.y = Number(saved.y) || p.y;
      p.z = Number(saved.z) || p.z;
      p.yaw = Number(saved.yaw) || 0;
      p.pitch = Number(saved.pitch) || 0;
    }
    this.clients.add(socket);
    this.players.set(socket, p);
    socket.write(new PacketWriter(0x02).string(p.uuid).string(p.name).build());
    this.joinPlay(p);
    if (setState) setState('play'); // required: otherwise all Play packets are parsed as Login
    return p;
  }
  joinPlay(p) {
    const s = p.socket;
    s.write(new PacketWriter(0x01).i32(p.eid).u8(0).i32(0).u8(1).u8(this.maxPlayers).string('default').bool(false).build());
    s.write(new PacketWriter(0x05).i32(0).i32(this.world.ground + 1).i32(0).build());
    s.write(new PacketWriter(0x08).f64(p.x).f64(p.y).f64(p.z).f32(p.yaw).f32(p.pitch).u8(0).build());
    this.broadcastTimeTo(s);
    this.sendChunks(p, 2);
    for (const e of this.entities.list()) s.write(spawnMobPacket(e));
    this.sendInventory(p);
    this.chat(p, `§a欢迎来到 VoxelMC Dedicated Server Core！`);
    this.chat(p, `§7输入 /help 查看命令。当前核心为自研 MVP，协议 47 / MC 1.8.9。`);
    this.broadcast(`§e${p.name} 加入了游戏`);
    if (this.resourcePack && this.resourcePack.url) {
      s.write(new PacketWriter(0x48).string(this.resourcePack.url).string(this.resourcePack.hash || '').build());
    }
    p.joined = true;
    this.modLoader.join(p);
  }
  sendChunks(p, radius) {
    const cx = Math.floor(p.x / 16), cz = Math.floor(p.z / 16);
    for (let dx = -radius; dx <= radius; dx++) for (let dz = -radius; dz <= radius; dz++) {
      const ch = this.world.chunk(cx + dx, cz + dz);
      p.socket.write(ch.packet(cx + dx, cz + dz));
    }
  }
  disconnect(socket, reason) {
    try { socket.write(new PacketWriter(0xff).string(reason).build()); } catch (e) {}
    try { socket.end(); } catch (e) {}
  }
  onPlay(socket, id, r, p) {
    if (!p || !p.joined) return;
    switch (id) {
      case 0x00: // keep alive
        void r.varInt();
        break;
      case 0x01: { // chat
        const text = r.string(256);
        if (!text.trim()) break;
        if (text.startsWith('/')) this.command(p, text.slice(1));
        else this.broadcast(`§f<${p.name}> ${text}`);
        this.modLoader.chat(p, text);
        break;
      }
      case 0x04: // position
        p.x = r.f64(); p.y = r.f64(); p.z = r.f64(); p.onGround = r.bool();
        break;
      case 0x05: { // position + look
        p.x = r.f64(); p.y = r.f64(); p.z = r.f64();
        p.yaw = r.f32(); p.pitch = r.f32(); p.onGround = r.bool();
        break;
      }
      case 0x06: // look
        p.yaw = r.f32(); p.pitch = r.f32(); p.onGround = r.bool();
        break;
      case 0x07: // flying
        p.onGround = r.bool();
        break;
      case 0x08: // player block placement
        this.handleBlockPlace(p, r);
        break;
      case 0x09: { // use item (empty) / held item change (1 byte slot)
        if (r.left >= 1) {
          const slot = r.i8();
          if (slot >= 0 && slot < HOTBAR_SIZE) {
            p.inventory.heldSlot = slot;
            p.socket.write(heldItemPacket(slot));
          }
        }
        break;
      }
      case 0x0a: { // player digging (status byte + position + face byte)
        if (r.left >= 10) this.handleBlockDig(p, r);
        break;
      }
      case 0x15: // client settings
        r.string(16); r.u8(); r.i8(); r.bool();
        for (let i = 0; i < 4; i++) r.u8();
        break;
      case 0x17: { // plugin message
        const ch = r.string(20); const len = r.varInt(); r.bytes(Math.max(0, Math.min(32767, len)));
        void ch;
        break;
      }
      case 0x16: { // resource pack status
        const st = r.varInt();
        this.log('info', `${p.name} 资源包状态：${st}`);
        break;
      }
      default: break;
    }
  }
  async command(p, text) {
    const parts = text.split(/\s+/).filter(Boolean);
    const name = (parts.shift() || '').toLowerCase();
    const args = parts;
    const c = this.commands.get(name);
    if (c) {
      try { await c.fn(this.makeApi(), p, args); }
      catch (e) { this.chat(p, '§c命令执行失败：' + e.message); }
      return;
    }
    const handled = await this.modLoader.command(p, name, args);
    if (!handled) this.chat(p, `§c未知命令：/${name}。输入 /help 查看命令。`);
  }
  chat(p, text) {
    try { p.socket.write(new PacketWriter(0x02).string(text).build()); } catch (e) {}
  }
  broadcast(text) {
    const b = new PacketWriter(0x02).string(text).build();
    for (const s of this.clients) if (s.writable) try { s.write(b); } catch (e) {}
    this.log('chat', text.replace(/§./g, ''));
  }
  broadcastRaw(buf) {
    for (const s of this.clients) if (s.writable !== false) try { s.write(buf); } catch (e) {}
  }
  broadcastTimeTo(socket) {
    const t = this.time != null ? this.time : ((Date.now() - this.startedAt) / 50) % 24000;
    socket.write(new PacketWriter(0x03).i64(0).i64(Math.floor(t)).build());
  }
  broadcastTime() {
    const t = this.time != null ? this.time : ((Date.now() - this.startedAt) / 50) % 24000;
    const b = new PacketWriter(0x03).i64(0).i64(Math.floor(t)).build();
    for (const s of this.clients) if (s.writable) try { s.write(b); } catch (e) {}
  }
  teleport(p, x, y, z) {
    p.x = x; p.y = y; p.z = z;
    p.socket.write(new PacketWriter(0x08).f64(x).f64(y).f64(z).f32(p.yaw).f32(p.pitch).u8(0).build());
  }
  // --- inventory / block interaction ---------------------------------------
  sendInventory(p) {
    p.socket.write(windowItemsPacket(p.inventory));
    p.socket.write(heldItemPacket(p.inventory.heldSlot));
  }
  sendSlot(p, slot) {
    p.socket.write(setSlotPacket(slot, p.inventory.get(slot)));
  }
  broadcastBlockChange(x, y, z, id, meta = 0) {
    const b = blockChangePacket(x, y, z, id, meta);
    for (const s of this.clients) if (s.writable) try { s.write(b); } catch (e) {}
  }
  inReach(p, x, y, z) {
    const dx = x + 0.5 - p.x, dy = y + 0.5 - p.y, dz = z + 0.5 - p.z;
    return dx * dx + dy * dy + dz * dz <= 36; // 6-block reach; generous for MVP
  }
  handleBlockPlace(p, r) {
    const { x, y, z } = readPosition(r);
    const face = r.i8();
    const held = readSlot(r);
    if (r.left >= 12) { r.f32(); r.f32(); r.f32(); } // cursor x/y/z (unused)
    if (!held || !PLACEABLE.has(held.id)) return;
    const off = FACE_OFFSETS[face] || [0, 0, 0];
    const tx = x + off[0], ty = y + off[1], tz = z + off[2];
    if (ty < 0 || ty >= 256 || !this.inReach(p, tx, ty, tz)) return;
    if (this.world.getBlock(tx, ty, tz) !== BLOCK.AIR) return; // only air is replaceable
    this.world.setBlock(tx, ty, tz, held.id, 0);
    this.broadcastBlockChange(tx, ty, tz, held.id, 0);
    if (p.inventory.consumeHeld(1)) this.sendSlot(p, p.inventory.heldSlot);
  }
  handleBlockDig(p, r) {
    const status = r.i8();
    const { x, y, z } = readPosition(r);
    r.i8(); // face hit (unused)
    if (status !== 2 || !this.inReach(p, x, y, z)) return; // 2 = finished digging
    const current = this.world.getBlock(x, y, z);
    if (current === BLOCK.AIR || current === BLOCK.BEDROCK) return;
    this.world.setBlock(x, y, z, BLOCK.AIR, 0);
    this.broadcastBlockChange(x, y, z, BLOCK.AIR, 0);
    const drop = dropForBlock(current);
    if (drop) for (const slot of p.inventory.add(drop, 1)) this.sendSlot(p, slot);
  }
  tick() {
    this.broadcastTime();
    this.world.time = this.time;
    this.entities.update(0.05, { players: [...this.players.values()] });
    if (++this.saveTicks % 400 === 0) {
      try { this.saveWorld(); } catch (e) { this.log('warn', '自动保存失败：' + e.message); }
    }
    for (const p of this.players.values()) {
      // keep every player inside the generated chunk radius: send new chunks when crossing a chunk border
      const cx = Math.floor(p.x / 16), cz = Math.floor(p.z / 16);
      if (!p.lastChunk || p.lastChunk[0] !== cx || p.lastChunk[1] !== cz) {
        p.lastChunk = [cx, cz];
        this.sendChunks(p, 2);
      }
    }
  }
  saveWorld() {
    return this.persistence.saveWorld(this.world, {
      time: this.time,
      players: [...this.players.values()],
      entityManager: this.entities
    });
  }
}
