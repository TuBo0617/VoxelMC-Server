// Minecraft Java protocol helpers for VoxelMC Dedicated Server Core (protocol 47 / MC 1.8.9).
import crypto from 'node:crypto';
export const PROTOCOL = 47;

export function writeVarInt(value) {
  let v = value >>> 0;
  const out = [];
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v) b |= 0x80;
    out.push(b);
  } while (v);
  return Buffer.from(out);
}

export class PacketReader {
  constructor(buf) {
    this.buf = buf;
    this.off = 0;
  }
  get left() { return this.buf.length - this.off; }
  u8() { return this.buf.readUInt8(this.off++); }
  i8() { const v = this.buf.readInt8(this.off++); return v; }
  bool() { return this.u8() !== 0; }
  i16() { const v = this.buf.readInt16BE(this.off); this.off += 2; return v; }
  u16() { const v = this.buf.readUInt16BE(this.off); this.off += 2; return v; }
  i32() { const v = this.buf.readInt32BE(this.off); this.off += 4; return v; }
  i64() {
    const hi = this.buf.readInt32BE(this.off);
    const lo = this.buf.readUInt32BE(this.off + 4);
    this.off += 8;
    return { hi, lo };
  }
  f32() { const v = this.buf.readFloatBE(this.off); this.off += 4; return v; }
  f64() { const v = this.buf.readDoubleBE(this.off); this.off += 8; return v; }
  varInt() {
    let v = 0, shift = 0, b;
    do {
      b = this.u8();
      v |= (b & 0x7f) << shift;
      shift += 7;
      if (shift > 35) throw new Error('VarInt too long');
    } while (b & 0x80);
    return v | 0;
  }
  string(max = 32767) {
    const n = this.varInt();
    if (n < 0 || n > max || n > this.left) throw new Error('bad string length ' + n);
    const s = this.buf.toString('utf8', this.off, this.off + n);
    this.off += n;
    return s;
  }
  bytes(n) {
    if (n < 0 || n > this.left) throw new Error('bad byte length ' + n);
    const b = this.buf.subarray(this.off, this.off + n);
    this.off += n;
    return b;
  }
}

export class PacketWriter {
  constructor(id) {
    this.parts = [writeVarInt(id)];
  }
  u8(v) { const b = Buffer.alloc(1); b.writeUInt8(v & 0xff, 0); this.parts.push(b); return this; }
  i8(v) { const b = Buffer.alloc(1); b.writeInt8(v, 0); this.parts.push(b); return this; }
  bool(v) { return this.u8(v ? 1 : 0); }
  i16(v) { const b = Buffer.alloc(2); b.writeInt16BE(v, 0); this.parts.push(b); return this; }
  u16(v) { const b = Buffer.alloc(2); b.writeUInt16BE(v & 0xffff, 0); this.parts.push(b); return this; }
  i32(v) { const b = Buffer.alloc(4); b.writeInt32BE(v | 0, 0); this.parts.push(b); return this; }
  i64(v) {
    const b = Buffer.alloc(8);
    if (typeof v === 'number') { b.writeInt32BE(Math.floor(v / 0x100000000), 0); b.writeUInt32BE(v >>> 0, 4); }
    else { b.writeInt32BE(v.hi, 0); b.writeUInt32BE(v.lo, 4); }
    this.parts.push(b); return this;
  }
  f32(v) { const b = Buffer.alloc(4); b.writeFloatBE(v, 0); this.parts.push(b); return this; }
  f64(v) { const b = Buffer.alloc(8); b.writeDoubleBE(v, 0); this.parts.push(b); return this; }
  varInt(v) { this.parts.push(writeVarInt(v)); return this; }
  string(v) {
    const b = Buffer.from(String(v), 'utf8');
    if (b.length > 32767) throw new Error('string too long');
    this.parts.push(writeVarInt(b.length), b);
    return this;
  }
  raw(b) { this.parts.push(Buffer.from(b)); return this; }
  build() {
    const body = Buffer.concat(this.parts);
    return Buffer.concat([writeVarInt(body.length), body]);
  }
}

export function parseFrames(buffer) {
  const frames = [];
  let off = 0;
  while (off < buffer.length) {
    let len = 0, shift = 0, b, ok = false;
    const start = off;
    do {
      if (off >= buffer.length) break;
      b = buffer[off++];
      len |= (b & 0x7f) << shift;
      shift += 7;
      if (!(b & 0x80)) { ok = true; break; }
    } while (shift < 35);
    if (!ok) { off = start; break; }
    if (len <= 0 || off + len > buffer.length) { off = start; break; }
    frames.push({ payload: buffer.subarray(off, off + len), length: len });
    off += len;
  }
  return { frames, rest: buffer.subarray(off) };
}

export function uuidFromName(name) {
  const offlinePlayer = 'OfflinePlayer:' + name.toLowerCase();
  const md5 = crypto.createHash('md5').update(offlinePlayer, 'utf8').digest();
  md5[6] = (md5[6] & 0x0f) | 0x30;
  md5[8] = (md5[8] & 0x3f) | 0x80;
  const h = md5.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
