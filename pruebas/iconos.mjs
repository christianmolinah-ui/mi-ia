// Dibuja los iconos PNG de la app sin librerías.
import zlib from 'node:zlib';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const len = Buffer.alloc(4), crc = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  crc.writeUInt32BE(zlib.crc32(body));
  return Buffer.concat([len, body, crc]);
};
const inBubble = (x, y) => {
  const dx = Math.max(Math.abs(x - 0.5) - 0.13, 0), dy = Math.max(Math.abs(y - 0.46) - 0.05, 0);
  return Math.hypot(dx, dy) < 0.13 || (x > 0.33 && x < 0.47 && y > 0.5 && y < 0.75 - (x - 0.33));
};
const inDot = (x, y) => [0.39, 0.5, 0.61].some((c) => Math.hypot(x - c, y - 0.46) < 0.032);
for (const size of [180, 192, 512]) {
  const raw = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let white = 0;
    for (let s = 0; s < 16; s++) {
      const u = (x + (s % 4 + 0.5) / 4) / size, v = (y + (Math.floor(s / 4) + 0.5) / 4) / size;
      if (inBubble(u, v) && !inDot(u, v)) white++;
    }
    [11, 107, 93].forEach((c, i) => { raw[y * (size * 3 + 1) + 1 + x * 3 + i] = Math.round(c + (255 - c) * white / 16); });
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head[8] = 8; head[9] = 2;
  writeFileSync(path.resolve(import.meta.dirname, `../mi-ia/icon-${size}.png`), Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}
