import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const outPath = path.resolve(__dirname, '..', 'build', 'icon.ico');

// CRC32 table for PNG chunks
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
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
    raw[y * (stride + 1)] = 0; // filter None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const compressed = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function renderIconRgba(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const samples = 4; // 4x4 supersampling for crisp edges
  const cx = size / 2;
  const cy = size / 2;
  const unit = size / 32;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;

      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const px = x + (sx + 0.5) / samples;
          const py = y + (sy + 0.5) / samples;
          const dx = (px - cx) / unit;
          const dy = (py - cy) / unit;
          const dist = Math.hypot(dx, dy);

          if (dist <= 14.8) {
            // Obsidian dark circle background (#141820)
            let cr = 20;
            let cg = 24;
            let cb = 32;
            const ca = 255;

            if (dist > 13.4) {
              // Subtle outer rim (#2e3848)
              cr = 46;
              cg = 56;
              cb = 72;
            } else if (dist >= 8.0 && dist <= 11.8) {
              // Ring gauge: emerald active arc (~270deg), slate track
              const angle = Math.atan2(dy, dx);
              const isActive = angle > -Math.PI * 0.75 && angle < Math.PI * 0.85;
              if (isActive) {
                // Emerald gradient from emerald-400 to cyan-400
                const t = (angle + Math.PI * 0.75) / (Math.PI * 1.6);
                cr = Math.round(52 + (56 - 52) * t);
                cg = Math.round(211 + (189 - 211) * t);
                cb = Math.round(153 + (248 - 153) * t);
              } else {
                cr = 51;
                cg = 65;
                cb = 85;
              }
            } else if (dist <= 3.6) {
              // Bright center indicator dot (#38bdf8)
              cr = 56;
              cg = 189;
              cb = 248;
            }

            rSum += cr * ca;
            gSum += cg * ca;
            bSum += cb * ca;
            aSum += ca;
          }
        }
      }

      const totalSamples = samples * samples;
      const outIdx = (y * size + x) * 4;
      const alpha = aSum / totalSamples;
      if (alpha > 0) {
        rgba[outIdx] = Math.round(rSum / aSum);
        rgba[outIdx + 1] = Math.round(gSum / aSum);
        rgba[outIdx + 2] = Math.round(bSum / aSum);
        rgba[outIdx + 3] = Math.round(alpha);
      }
    }
  }
  return rgba;
}

function buildIco(sizes) {
  const images = sizes.map((size) => ({
    size,
    png: encodePng(size, size, renderIconRgba(size)),
  }));

  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // ICO type
  header.writeUInt16LE(images.length, 4);

  const dirEntries = [];
  let offset = 6 + images.length * 16;

  for (const img of images) {
    const entry = Buffer.alloc(16);
    entry[0] = img.size >= 256 ? 0 : img.size;
    entry[1] = img.size >= 256 ? 0 : img.size;
    entry[2] = 0; // palette
    entry[3] = 0; // reserved
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(img.png.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += img.png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...images.map((i) => i.png)]);
}

mkdirSync(path.dirname(outPath), { recursive: true });
const ico = buildIco([256, 64, 48, 32, 16]);
writeFileSync(outPath, ico);
console.log(`[icon] generated ${outPath} (${ico.length} bytes)`);
