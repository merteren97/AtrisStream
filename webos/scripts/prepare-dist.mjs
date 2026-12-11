import fs from "fs";
import path from "path";
import zlib from "zlib";

const rootDir = path.resolve(import.meta.dirname, "..");
const distDir = path.join(rootDir, "dist");

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createSolidPrismPng(width, height, withPrismAccent = true) {
  const rowBytes = width * 4 + 1;
  const raw = Buffer.alloc(rowBytes * height);

  const cx = width * 0.5;
  const cy = height * 0.5;
  const minDim = Math.min(width, height);

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowBytes;
    raw[rowStart] = 0; // filter type 0
    for (let x = 0; x < width; x += 1) {
      const idx = rowStart + 1 + x * 4;
      let r = 9;
      let g = 13;
      let b = 23;

      if (withPrismAccent) {
        const dx = (x - cx) / (minDim * 0.38);
        const dy = (y - cy) / (minDim * 0.38);
        // Subtle Electric Cyan -> Indigo chevron accent band
        if (dx > -0.6 && dx < 0.7 && Math.abs(dy) < 0.55 - dx * 0.45) {
          if (dx > 0.0) {
            r = 56;
            g = 189;
            b = 248;
          } else {
            r = 228;
            g = 238;
            b = 252;
          }
        }
      }

      raw[idx] = r;
      raw[idx + 1] = g;
      raw[idx + 2] = b;
      raw[idx + 3] = 255;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw, { level: 6 });
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

fs.mkdirSync(distDir, { recursive: true });
fs.copyFileSync(
  path.join(rootDir, "appinfo.json"),
  path.join(distDir, "appinfo.json")
);

fs.writeFileSync(path.join(distDir, "icon.png"), createSolidPrismPng(80, 80, true));
fs.writeFileSync(path.join(distDir, "largeIcon.png"), createSolidPrismPng(130, 130, true));
fs.writeFileSync(
  path.join(distDir, "splashBackground.png"),
  createSolidPrismPng(1920, 1080, false)
);

console.log("[prepare-dist] Copied appinfo.json and generated icon/splash PNGs into dist/");
