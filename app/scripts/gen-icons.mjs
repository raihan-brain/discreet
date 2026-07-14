// Generates placeholder app icons (indigo rounded square + chat bubble) with
// zero dependencies: raw RGBA scanlines -> zlib deflate -> hand-built PNG/ICO.
// Rerun any time: `npm run gen-icons`. Replace with real art later via
// `npm run tauri icon <your-image.png>`.
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const outDir = join(dirname(fileURLToPath(import.meta.url)), "..", "src-tauri", "icons");
mkdirSync(outDir, { recursive: true });

const CRC_TABLE = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function drawPixel(size, x, y) {
  // Rounded-square background with a simple chat-bubble cutout.
  const r = size * 0.22;
  const inCorner = (cx, cy) => (x - cx) ** 2 + (y - cy) ** 2 > r * r;
  const outside =
    (x < r && y < r && inCorner(r, r)) ||
    (x >= size - r && y < r && inCorner(size - r, r)) ||
    (x < r && y >= size - r && inCorner(r, size - r)) ||
    (x >= size - r && y >= size - r && inCorner(size - r, size - r));
  if (outside) return [0, 0, 0, 0];

  // bubble: white ellipse in the middle with a tail
  const bx = (x - size / 2) / (size * 0.30);
  const by = (y - size * 0.45) / (size * 0.22);
  const inBubble = bx * bx + by * by <= 1;
  const inTail =
    y >= size * 0.60 &&
    y <= size * 0.78 &&
    x >= size * 0.34 &&
    x <= size * 0.34 + (size * 0.78 - y) * 0.9;
  if (inBubble || inTail) return [255, 255, 255, 255];

  // vertical indigo gradient
  const t = y / size;
  return [Math.round(99 + 30 * t), Math.round(102 - 20 * t), 241, 255];
}

function png(size) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    const row = y * (size * 4 + 1);
    raw[row] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = drawPixel(size, x, y);
      raw.set([r, g, b, a], row + 1 + x * 4);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ICO container embedding a single PNG (valid since Vista).
function ico(pngBuf, size) {
  const header = Buffer.alloc(6 + 16);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(1, 4); // count
  header[6] = size >= 256 ? 0 : size;
  header[7] = size >= 256 ? 0 : size;
  header[12] = 32; // bpp
  header.writeUInt32LE(pngBuf.length, 6 + 8);
  header.writeUInt32LE(6 + 16, 6 + 12); // offset
  return Buffer.concat([header, pngBuf]);
}

writeFileSync(join(outDir, "32x32.png"), png(32));
writeFileSync(join(outDir, "128x128.png"), png(128));
writeFileSync(join(outDir, "128x128@2x.png"), png(256));
writeFileSync(join(outDir, "icon.png"), png(512));
writeFileSync(join(outDir, "icon.ico"), ico(png(256), 256));
console.log(`icons written to ${outDir}`);
