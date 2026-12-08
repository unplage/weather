// scripts/gen-icons.mjs — 生成 PWA 图标（纯 Node，无依赖）
// 输出 icons/icon-192.png、icon-512.png、apple-touch-icon.png（180）、icon-maskable-512.png
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(root, 'icons');

const BG = [30, 136, 229];
const SUN = [255, 213, 79];
const RAY = [255, 241, 118];

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let k = 0; k < 8; k++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePNG(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // RGBA
  ihdr[10] = 0;  // compression
  ihdr[11] = 0;  // filter
  ihdr[12] = 0;  // interlace
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter none
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

function render(size, { fullBleed = false } = {}) {
  const SS = 3; // 超采样抗锯齿
  const S = size * SS;
  const acc = new Float64Array(size * size * 4);
  const cx = S / 2;
  const cy = S / 2;
  const rSun = S * 0.20;
  const rRayIn = S * 0.285;
  const rRayOut = S * 0.40;
  const rayHalf = 0.085;

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const dist = Math.hypot(dx, dy);
      let col = BG;
      if (fullBleed) {
        col = BG;
      } else {
        // 圆角方块
        const pad = S * 0.02;
        const r = S * 0.22;
        const qx = Math.abs(dx) - (S / 2 - pad - r);
        const qy = Math.abs(dy) - (S / 2 - pad - r);
        const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0);
        if (outside > r) { col = null; }
      }
      if (col) {
        if (dist < rSun) {
          col = SUN;
        } else if (dist >= rRayIn && dist <= rRayOut) {
          const ang = Math.atan2(dy, dx);
          const step = (Math.PI * 2) / 8;
          const off = Math.abs(((ang % step) + step) % step - step / 2);
          // 角度越靠近射线中心越亮，做一点软化
          const half = rayHalf * (1 - (dist - rRayIn) / (rRayOut - rRayIn) * 0.35);
          if (off < half) col = RAY;
        }
      }
      const px = Math.floor(y / SS) * size + Math.floor(x / SS);
      if (col) {
        acc[px * 4] += col[0];
        acc[px * 4 + 1] += col[1];
        acc[px * 4 + 2] += col[2];
        acc[px * 4 + 3] += 255;
      }
    }
  }
  const n = SS * SS;
  const out = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const a = acc[i * 4 + 3] / n;
    out[i * 4] = Math.round((acc[i * 4] / n));
    out[i * 4 + 1] = Math.round((acc[i * 4 + 1] / n));
    out[i * 4 + 2] = Math.round((acc[i * 4 + 2] / n));
    out[i * 4 + 3] = Math.round(a);
  }
  return out;
}

mkdirSync(outDir, { recursive: true });

const targets = [
  ['icon-192.png', 192, {}],
  ['icon-512.png', 512, {}],
  ['apple-touch-icon.png', 180, { fullBleed: true }],
  ['icon-maskable-512.png', 512, { fullBleed: true }]
];

for (const [name, size, opts] of targets) {
  const rgba = render(size, opts);
  writeFileSync(resolve(outDir, name), encodePNG(size, size, rgba));
  console.log('生成', name, `${size}x${size}`);
}
