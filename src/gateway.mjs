// VoxelMC Web Client WebSocket Gateway — MVP.
//
// The web client (OpusMC src/js/net.js, NetClient) speaks a WebSocket protocol:
//   text frames:  {"t":"hello"|"chat"|"tick"|"settings"|"dig"|...}
//   binary frames: chunk type 1 / light type 2, palette + 4096 indices per section
// The self-written server core speaks Minecraft Java protocol 47 over TCP.
// This module bridges them in-process: it embeds a VoxelServer and translates
// its internal packets / world data into messages NetClient understands.
//
// No third-party dependencies: the RFC 6455 server is implemented with node:http.

import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VoxelServer } from './core.mjs';
import { BLOCK } from './world.mjs';
import { PacketReader, parseFrames, uuidFromName } from './protocol.mjs';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const SECTIONS = 5; // core sends sections 0..4 (world y = 0..79); NetClient section index == world y / 16
const MAX_CHUNK_RADIUS = 3; // keep the first join small (client default rd=10 would be 441 chunks)

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number(v) || lo));

// ---------------------------------------------------------------------------
// Block state table. NetClient's stateMap is an array indexed by the palette
// values in a binary chunk; we use the core's numeric block id as state index.
// Unknown ids fall back to "stone" so terrain still renders solid.
// ---------------------------------------------------------------------------
const STATE_NAMES = {
  [BLOCK.AIR]: 'air',
  [BLOCK.STONE]: 'stone',
  [BLOCK.GRASS]: 'grass_block[snowy=false]',
  [BLOCK.DIRT]: 'dirt',
  [BLOCK.BEDROCK]: 'bedrock',
  [BLOCK.WATER]: 'water[level=0]',
  [BLOCK.SAND]: 'sand',
  [BLOCK.OAK_LOG]: 'oak_log[axis=y]',
  [BLOCK.OAK_LEAVES]: 'oak_leaves',
  [BLOCK.GOLD_ORE]: 'gold_ore',
  [BLOCK.IRON_ORE]: 'iron_ore',
  [BLOCK.COAL_ORE]: 'coal_ore',
  [BLOCK.DIAMOND_ORE]: 'diamond_ore',
  4: 'cobblestone',
  5: 'oak_planks',
  10: 'lava[level=0]',
  20: 'glass',
  35: 'white_wool',
  54: 'chest',
  62: 'furnace',
  63: 'oak_sign',
  64: 'oak_door',
  78: 'snow_block',
  80: 'ice',
  102: 'glass_pane',
};
export const STATE_LIST = Array.from({ length: 256 }, (_, i) => STATE_NAMES[i] || (i === 0 ? 'air' : 'stone'));
// vbiomeIndex() in the client looks up WG_DATA.biome_order by bare name.
export const BIOME_LIST = ['plains'];

const CHAT_COLORS = {
  '0': '#000000', '1': '#0000AA', '2': '#00AA00', '3': '#00AAAA', '4': '#AA0000',
  '5': '#AA00AA', '6': '#FFAA00', '7': '#AAAAAA', '8': '#555555', '9': '#5555FF',
  a: '#55FF55', b: '#55FFFF', c: '#FF5555', d: '#FF55FF', e: '#FFFF55', f: '#FFFFFF',
};
function colorize(text) {
  const s = String(text);
  const m = /§([0-9a-f])/i.exec(s);
  return {
    text: s.replace(/§./g, ''),
    color: m ? CHAT_COLORS[m[1].toLowerCase()] : undefined,
  };
}

// NetClient binary chunk frame, as parsed in onBinary():
// [u8 type=1][i32 cx][i32 cz][u8 sectionCount] then per section:
// [u16 paletteLen][paletteLen*u16 stateIds][4096 u8 indices if len>1]
// [u8 flags=1][2048 bytes sky light nibbles], then [256 bytes biome indices].
export function encodeChunkFrame(cx, cz, chunk) {
  const parts = [Buffer.alloc(10)];
  parts[0][0] = 1;
  parts[0].writeInt32LE(cx, 1);
  parts[0].writeInt32LE(cz, 5);
  parts[0][9] = SECTIONS;
  const blocks = chunk.blocks;
  for (let s = 0; s < SECTIONS; s++) {
    const palette = [];
    const paletteIndex = new Map();
    const indices = Buffer.alloc(4096);
    for (let j = 0; j < 4096; j++) {
      const y = s * 16 + (j >> 8);
      const z = (j >> 4) & 15;
      const x = j & 15;
      const id = blocks[(y * 16 + z) * 16 + x] & 0xff;
      let pi = paletteIndex.get(id);
      if (pi === undefined) { pi = palette.length; paletteIndex.set(id, pi); palette.push(id); }
      indices[j] = pi;
    }
    const pal = Buffer.alloc(2 + palette.length * 2);
    pal.writeUInt16LE(palette.length, 0);
    for (let i = 0; i < palette.length; i++) pal.writeUInt16LE(palette[i], 2 + i * 2);
    parts.push(pal);
    if (palette.length > 1) parts.push(indices);
    parts.push(Buffer.from([1])); // sky light present, block light absent
    parts.push(Buffer.alloc(2048, 0xff)); // full daylight nibbles
  }
  parts.push(Buffer.alloc(256, 0)); // every column -> BIOME_LIST[0] = plains
  return Buffer.concat(parts);
}

// Minimal RFC 6455 frame writer (server frames are never masked).
function sendFrame(socket, opcode, payload = Buffer.alloc(0)) {
  if (!socket || !socket.writable) return;
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  try { socket.write(Buffer.concat([header, payload])); } catch (e) { /* peer gone */ }
}

export class VoxelGateway {
  constructor(opts = {}) {
    this.opts = opts;
    this.port = Number(opts.port ?? process.env.GATEWAY_PORT ?? 8080);
    this.host = opts.host ?? process.env.GATEWAY_HOST ?? '0.0.0.0';
    this.log = opts.log || (() => {});
    this.server = opts.server || new VoxelServer({
      maxPlayers: opts.maxPlayers,
      motd: opts.motd,
      seed: opts.seed,
      world: opts.world,
      log: this.log,
    });
    this.clients = new Set();
    this.httpServer = null;
    this.timeTimer = null;
  }

  async start() {
    await this.server.modLoader.load();
    this.httpServer = http.createServer((_req, res) => {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('VoxelMC WebSocket Gateway — connect with ws://<host>:<port>');
    });
    this.httpServer.on('upgrade', (req, socket, head) => this.onUpgrade(req, socket, head));
    this.httpServer.on('error', err => this.log('error', '网关监听失败：' + err.message));
    await new Promise((resolve, reject) => {
      this.httpServer.once('error', reject);
      this.httpServer.listen(this.port, this.host, resolve);
    });
    this.port = this.httpServer.address().port; // port 0 is useful for tests
    // The core's tick loop is not started (no Java TCP listener); keep time in sync.
    this.timeTimer = setInterval(() => {
      try { this.server.broadcastTime(); } catch (e) { /* ignore */ }
    }, 1000);
    this.log('info', `VoxelMC 网页网关已启动：ws://${this.host}:${this.port}`);
    return this;
  }

  async stop() {
    if (this.timeTimer) clearInterval(this.timeTimer);
    this.timeTimer = null;
    for (const c of [...this.clients]) this.dropClient(c);
    if (this.httpServer) await new Promise(r => this.httpServer.close(r));
    this.httpServer = null;
    this.log('info', '网页网关已停止');
  }

  // ---- WebSocket transport -------------------------------------------------
  onUpgrade(req, socket, head) {
    if (String(req.headers.upgrade || '').toLowerCase() !== 'websocket' || !req.headers['sec-websocket-key']) {
      socket.destroy();
      return;
    }
    const accept = crypto.createHash('sha1')
      .update(String(req.headers['sec-websocket-key']) + WS_GUID, 'utf8')
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n'
    );
    const client = {
      socket,
      buf: Buffer.alloc(0),
      fragments: [],
      fragOpcode: 0,
      player: null,
      alive: true,
      sendJSON: o => sendFrame(socket, 1, Buffer.from(JSON.stringify(o))),
      sendBinary: b => sendFrame(socket, 2, b),
    };
    this.clients.add(client);
    socket.on('data', chunk => this.onData(client, chunk));
    socket.on('error', () => this.dropClient(client));
    socket.on('close', () => this.dropClient(client));
    if (head && head.length) this.onData(client, head);
  }

  onData(client, chunk) {
    let buf = Buffer.concat([client.buf, chunk]);
    while (buf.length >= 2) {
      const b0 = buf[0];
      const b1 = buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buf.length < off + 2) break;
        len = buf.readUInt16BE(off); off += 2;
      } else if (len === 127) {
        if (buf.length < off + 8) break;
        const big = buf.readBigUInt64BE(off);
        if (big > BigInt(Number.MAX_SAFE_INTEGER)) { this.dropClient(client); return; }
        len = Number(big); off += 8;
      }
      let mask = null;
      if (masked) {
        if (buf.length < off + 4) break;
        mask = buf.subarray(off, off + 4); off += 4;
      }
      if (buf.length < off + len) break;
      const payload = Buffer.from(buf.subarray(off, off + len));
      if (mask) for (let i = 0; i < len; i++) payload[i] ^= mask[i % 4];
      buf = buf.subarray(off + len);
      this.onFrame(client, fin, opcode, payload);
      if (!client.alive) return;
    }
    client.buf = buf;
  }

  onFrame(client, fin, opcode, payload) {
    if (opcode === 0x8) { this.dropClient(client); return; }
    if (opcode === 0x9) { sendFrame(client.socket, 0xa, payload); return; }
    if (opcode === 0xa) return;
    if (opcode !== 0 && opcode !== 1 && opcode !== 2) return;
    if (opcode !== 0) { client.fragOpcode = opcode; client.fragments = []; }
    client.fragments.push(payload);
    if (!fin) return;
    const data = Buffer.concat(client.fragments);
    client.fragments = [];
    if (client.fragOpcode !== 1) return; // NetClient never sends binary frames
    let msg;
    try { msg = JSON.parse(data.toString('utf8')); }
    catch (e) { client.sendJSON({ t: 'error', msg: 'invalid json' }); return; }
    this.onMessage(client, msg);
  }

  dropClient(client) {
    if (!client.alive) return;
    client.alive = false;
    this.clients.delete(client);
    const p = client.player;
    if (p) {
      this.server.clients.delete(p.socket);
      this.server.players.delete(p.socket);
      this.server.broadcast(`§e${p.name} 离开了游戏`);
      try { this.server.modLoader.leave(p); } catch (e) { /* ignore */ }
      for (const other of this.clients) if (other.player) other.sendJSON({ t: 'remove', ids: [p.eid] });
    }
    try { sendFrame(client.socket, 0x8, Buffer.alloc(0)); client.socket.end(); }
    catch (e) { /* ignore */ }
  }

  // Every gateway player gets a "virtual socket" registered in the core's
  // client/player maps. Core packets written to it are translated to NetClient
  // messages, so core commands (chat, broadcast, teleport, chunks, time) work.
  makeVirtualSocket(client) {
    return {
      writable: true,
      remoteAddress: client.socket.remoteAddress,
      write: buf => {
        if (!client.alive || !Buffer.isBuffer(buf)) return true;
        try {
          // PacketWriter.build() includes the VarInt length prefix; the TCP path
          // strips it with parseFrames() before PacketReader sees the packet id.
          const { frames } = parseFrames(buf);
          for (const f of frames) {
            const r = new PacketReader(f.payload);
            const id = r.varInt();
            if (id === 0x02) {
              client.sendJSON({ t: 'chat', ...colorize(r.string(32767)) });
            } else if (id === 0x03) {
              r.i64(); // world age
              const t = r.i64();
              const day = t.hi * 0x100000000 + (t.lo >>> 0);
              const now = Date.now();
              if (now - (client.lastTimeSent || 0) >= 900) {
                client.lastTimeSent = now;
                client.sendJSON({ t: 'time', day, rate: 1 });
              }
            } else if (id === 0x08) {
              client.sendJSON({
                t: 'pos',
                x: r.f64(), y: r.f64(), z: r.f64(),
                yaw: r.f32(), pitch: r.f32(), id: 0,
              });
            } else if (id === 0x21) {
              const cx = r.i32(), cz = r.i32();
              r.bool(); const mask = r.u16(); const len = r.varInt();
              r.bytes(Math.max(0, Math.min(len, 8192 * 32)));
              void mask;
              client.sendBinary(encodeChunkFrame(cx, cz, this.server.world.chunk(cx, cz)));
            }
            // 0x01 (join game), 0x05 (spawn position), 0x48 (resource pack)
            // etc. are handled explicitly in onHello; the core's join packet
            // layout is not used verbatim by the web client.
          }
        } catch (e) {
          this.log('warn', '翻译核心数据包失败：' + e.message);
        }
        return true;
      },
      end: () => {},
      destroy: () => {},
    };
  }

  // ---- NetClient messages --------------------------------------------------
  onMessage(client, msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'hello') { this.onHello(client, msg); return; }
    if (!client.player || !client.alive) return;
    const p = client.player;
    switch (msg.t) {
      case 'chat': {
        const text = String(msg.text || '');
        if (!text.trim()) break;
        if (text.startsWith('/')) this.server.command(p, text.slice(1));
        else {
          this.server.broadcast(`§f<${p.name}> ${text}`);
          try { this.server.modLoader.chat(p, text); } catch (e) { /* ignore */ }
        }
        break;
      }
      case 'tick': {
        const pos = Array.isArray(msg.pos) ? msg.pos : null;
        if (!pos || pos.length < 3) break;
        const x = Number(pos[0]), y = Number(pos[1]), z = Number(pos[2]);
        if (![x, y, z].every(Number.isFinite)) break;
        p.x = x; p.y = y; p.z = z;
        if (Number.isFinite(Number(pos[3]))) p.yaw = Number(pos[3]);
        if (Number.isFinite(Number(pos[4]))) p.pitch = Number(pos[4]);
        p.onGround = !!pos[5];
        const cx = Math.floor(p.x / 16), cz = Math.floor(p.z / 16);
        if (!p.lastChunk || p.lastChunk[0] !== cx || p.lastChunk[1] !== cz) {
          p.lastChunk = [cx, cz];
          this.sendChunks(p, p.rd);
        }
        const now = Date.now();
        if (now - (p.lastMoveSent || 0) > 100) {
          p.lastMoveSent = now;
          for (const other of this.clients) {
            if (other === client || !other.player) continue;
            other.sendJSON({ t: 'move', id: p.eid, x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: p.pitch });
          }
        }
        break;
      }
      case 'settings':
        if (Number.isFinite(Number(msg.rd))) {
          const rd = clamp(msg.rd, 2, MAX_CHUNK_RADIUS);
          if (rd !== p.rd) { p.rd = rd; this.sendChunks(p, rd); }
        }
        break;
      case 'dig':
        if (msg.status === 2 && [msg.x, msg.y, msg.z].every(Number.isFinite)) {
          const x = Math.floor(msg.x), y = Math.floor(msg.y), z = Math.floor(msg.z);
          this.server.world.setBlock(x, y, z, BLOCK.AIR, 0);
          for (const c of this.clients) c.sendJSON({ t: 'block', x, y, z, s: BLOCK.AIR });
        }
        break;
      case 'tpok':
      case 'held':
      case 'creative':
      case 'click':
      case 'wclose':
      case 'button':
      case 'rename':
      case 'trade':
      case 'drop':
      case 'attack':
      case 'swing':
      case 'use':
      case 'release':
        // TODO(inventory/entities): resource pack and item stacks are not
        // implemented in this MVP; acknowledge nothing so the client keeps its
        // own prediction until a later milestone adds server-side state.
        break;
      default:
        break;
    }
  }

  onHello(client, hello) {
    if (client.player) return;
    if (hello.version !== undefined && Number(hello.version) !== 1) {
      client.sendJSON({ t: 'kick', reason: '网关仅支持协议版本 1' });
      this.dropClient(client);
      return;
    }
    const name = String(hello.name || '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 16) || 'Player';
    const p = {
      socket: this.makeVirtualSocket(client),
      name,
      uuid: uuidFromName(name),
      eid: this.server.nextEid++,
      x: 0.5,
      y: this.server.world.ground + 2,
      z: 0.5,
      yaw: 0,
      pitch: 0,
      onGround: true,
      joined: true,
      gatewayClient: client,
      rd: clamp(hello.rd, 2, MAX_CHUNK_RADIUS),
      lastChunk: null,
    };
    client.player = p;
    this.server.clients.add(p.socket);
    this.server.players.set(p.socket, p);

    // states/biomes must precede chunks and login (NetClient needs stateMap in
    // onBinary and enterWorld needs dim/minY before pos).
    client.sendJSON({ t: 'states', list: STATE_LIST });
    client.sendJSON({ t: 'biomes', list: BIOME_LIST });
    client.sendJSON({ t: 'login', eid: p.eid, dim: 0, minY: 0, mode: 'survival', name: p.name });
    client.sendJSON({ t: 'pos', x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: p.pitch, id: 0 });
    client.sendJSON({ t: 'abilities', flags: 0 });
    const current = this.server.time != null ? this.server.time
      : ((Date.now() - this.server.startedAt) / 50) % 24000;
    client.sendJSON({ t: 'time', day: Math.floor(current), rate: 1 });
    this.sendPlayers();

    // Other already-connected web players appear as remote player entities.
    for (const other of this.clients) {
      if (other === client || !other.player) continue;
      const o = other.player;
      client.sendJSON({ t: 'spawn', id: o.eid, type: 'player', name: o.name, uuid: o.uuid, x: o.x, y: o.y, z: o.z, yaw: o.yaw, pitch: o.pitch });
      other.sendJSON({ t: 'spawn', id: p.eid, type: 'player', name: p.name, uuid: p.uuid, x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: p.pitch });
    }

    this.server.chat(p, '§a欢迎来到 VoxelMC 网页网关（MVP）！');
    this.server.broadcast(`§e${p.name} 通过网页客户端加入了游戏`);
    try { this.server.modLoader.join(p); } catch (e) { /* ignore */ }
    this.sendChunks(p, p.rd);
  }

  sendChunks(p, radius) {
    // Encode straight from the core world instead of round-tripping through
    // the Java chunk packet (which the web client cannot consume anyway).
    const r = clamp(radius, 2, MAX_CHUNK_RADIUS);
    const cx = Math.floor(p.x / 16), cz = Math.floor(p.z / 16);
    for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
      const x = cx + dx, z = cz + dz;
      p.gatewayClient.sendBinary(encodeChunkFrame(x, z, this.server.world.chunk(x, z)));
    }
  }

  sendPlayers() {
    const list = [...this.server.players.values()].map(p => ({ uuid: p.uuid, name: p.name }));
    for (const c of this.clients) if (c.player) c.sendJSON({ t: 'players', list });
  }
}

// ---- CLI ------------------------------------------------------------------
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq >= 0) out[a.slice(2, eq)] = a.slice(eq + 1);
    else if (i + 1 < argv.length) out[a.slice(2)] = argv[++i];
    else out[a.slice(2)] = true;
  }
  return out;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const a = parseArgs(process.argv.slice(2));
  const gateway = new VoxelGateway({
    port: Number(a.port ?? process.env.GATEWAY_PORT ?? 8080),
    host: a.host ?? process.env.GATEWAY_HOST ?? '0.0.0.0',
    maxPlayers: Number(a['max-players'] ?? 20),
    motd: a.motd ?? 'VoxelMC Gateway MVP',
    seed: a.seed ?? process.env.SEED ?? 'voxelmc',
    log: (level, msg) => console.log(`[${level}] ${msg}`),
  });
  await gateway.start();
  const shutdown = async () => { try { await gateway.stop(); } finally { process.exit(0); } };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
