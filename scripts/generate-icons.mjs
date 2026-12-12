import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const cx = size / 2;
  const cy = size / 2;
  const radius = size * 0.44;
  const innerRadius = size * 0.29;
  const cornerR = size * 0.22;
  const pad = size * 0.05;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      // Rounded square SDF
      const qx = Math.abs(x - cx) - (size / 2 - pad - cornerR);
      const qy = Math.abs(y - cy) - (size / 2 - pad - cornerR);
      const distRect =
        Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - cornerR;

      if (distRect > 0.8) {
        rgba[idx + 3] = 0;
        continue;
      }

      const alphaBg = Math.max(0, Math.min(1, 0.8 - distRect));
      // Base dark teal surface
      let r = 11 + Math.round((y / size) * 8);
      let g = 20 + Math.round((x / size) * 20);
      let b = 26 + Math.round((y / size) * 14);

      // Emerald border
      if (distRect > -size * 0.032) {
        r = 0;
        g = 168;
        b = 132;
      }

      // Speech bubble circle
      const dBubble = Math.hypot(x - cx, y - (cy - size * 0.01));
      const inTail =
        x >= size * 0.21 &&
        x <= size * 0.37 &&
        y >= size * 0.62 &&
        y <= size * 0.79 &&
        x - size * 0.21 <= (size * 0.79 - y) * 0.95;

      if (dBubble <= innerRadius || inTail) {
        const t = (x + y) / (size * 2);
        r = Math.round(37 * (1 - t) + 0 * t);
        g = Math.round(211 * (1 - t) + 168 * t);
        b = Math.round(102 * (1 - t) + 132 * t);
      }

      // 3 agent nodes inside bubble
      const dotR = size * 0.042;
      for (const offset of [-0.11, 0, 0.11]) {
        if (Math.hypot(x - (cx + size * offset), y - (cy - size * 0.01)) <= dotR) {
          r = 11;
          g = 20;
          b = 26;
        }
      }

      // Cyan AI spark badge top-right
      const dBadge = Math.hypot(x - size * 0.75, y - size * 0.26);
      if (dBadge <= size * 0.085) {
        r = 11;
        g = 20;
        b = 26;
      }
      if (dBadge <= size * 0.062) {
        r = 56;
        g = 189;
        b = 248;
      }

      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = Math.round(alphaBg * 255);
    }
  }
  return encodePng(size, size, rgba);
}

const outDir = path.resolve(process.cwd(), 'build');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'icon.png'), renderIcon(512));
fs.writeFileSync(path.join(outDir, 'tray-icon.png'), renderIcon(32));
console.log('Generated build/icon.png (512x512) and build/tray-icon.png (32x32)');
