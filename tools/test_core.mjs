// Minimal protocol smoke test for the self-written VoxelMC Server Core.
import net from 'node:net';
import { PacketWriter, parseFrames, PROTOCOL } from '../src/protocol.mjs';

const PORT = Number(process.argv[2] || 25566);

function handshake(next) {
  return new PacketWriter(0x00).varInt(PROTOCOL).string('127.0.0.1').u16(PORT).varInt(next).build();
}
function collectOnce(next, extra = Buffer.alloc(0)) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(PORT, '127.0.0.1', () => {
      socket.write(handshake(next));
      if (extra.length) socket.write(extra);
    });
    let buf = Buffer.alloc(0);
    const ids = [];
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('timeout; ids=' + ids.join(','))); }, 5000);
    socket.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      const { frames, rest } = parseFrames(buf);
      buf = rest;
      for (const f of frames) {
        const payload = f.payload;
        let id = 0, shift = 0, b;
        let off = 0;
        do {
          b = payload[off++];
          id |= (b & 0x7f) << shift;
          shift += 7;
        } while (b & 0x80 && shift < 35);
        ids.push(id);
        if (next === 1 && id === 0) {
          clearTimeout(timer);
          socket.end();
          resolve({ ids, payload });
        }
        if (next === 2 && ids.length >= 4) {
          clearTimeout(timer);
          socket.end();
          resolve({ ids, payload });
        }
      }
    });
    socket.on('error', e => { clearTimeout(timer); reject(e); });
  });
}

const status = await collectOnce(1, new PacketWriter(0x00).build());
console.log('STATUS packet ids:', status.ids.join(','));
const loginStart = new PacketWriter(0x00).string('CoreTester').build();
const login = await collectOnce(2, loginStart);
console.log('LOGIN packet ids:', login.ids.join(','));
if (!status.ids.includes(0)) throw new Error('status response missing');
if (!login.ids.includes(0x02)) throw new Error('login success missing');
if (!login.ids.includes(0x01)) throw new Error('join game missing');
console.log('SMOKE TEST OK');
