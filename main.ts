// png-squeeze-01-run-20261127 entry: lossless PNG recompressor.
// Reads each /input/<id>/image.png (1280x720 RGBA stored PNG) and writes
// /output/<id>/image.png with the same pixels in as few bytes as possible.
// Strategy: decode to RGBA, try every lossless colour-type reduction that
// fits the pixels (palette in two orderings, grey, grey+alpha, RGB, RGBA),
// filter each four ways (per-row adaptive minimum-sum-of-absolute-signed-
// differences, fixed Sub, fixed Up, fixed Paeth), rank all streams with a
// fast level-6 deflate, re-deflate the three smallest at level 9 (plus two
// extra level-9 settings on the winner), and keep the smallest PNG file.
// Fully deterministic: fixed candidate order, fixed tie-breaks, no clock,
// no randomness, no environment input. Node stdlib only.

import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

// ---------- CRC32 (PNG polynomial) ----------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  typeBuf.copy(out, 4);
  data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 8 + data.length);
  return out;
}

// ---------- PNG decoding ----------

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function bytesPerPixel(colorType) {
  if (colorType === 6) return 4;
  if (colorType === 2) return 3;
  if (colorType === 4) return 2;
  return 1;
}

function decodePng(buf) {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error("not a PNG file");
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 6;
  let interlace = 0;
  let palette = null;
  let trns = null;
  const idatParts = [];
  let offset = 8;
  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString("ascii", offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === "PLTE") {
      palette = Buffer.from(data);
    } else if (type === "tRNS") {
      trns = Buffer.from(data);
    } else if (type === "IDAT") {
      idatParts.push(Buffer.from(data));
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }
  if (bitDepth !== 8 || interlace !== 0) {
    throw new Error("unsupported PNG encoding");
  }
  const raw = zlib.inflateSync(Buffer.concat(idatParts));
  const bpp = bytesPerPixel(colorType);
  const rowBytes = width * bpp;
  const pixels = new Uint8Array(rowBytes * height);
  let pos = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[pos];
    pos += 1;
    const rowStart = y * rowBytes;
    const prevStart = rowStart - rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const value = raw[pos + x];
      const left = x >= bpp ? pixels[rowStart + x - bpp] : 0;
      const up = y > 0 ? pixels[prevStart + x] : 0;
      const upLeft = y > 0 && x >= bpp ? pixels[prevStart + x - bpp] : 0;
      let recon = value;
      if (filter === 1) recon = value + left;
      else if (filter === 2) recon = value + up;
      else if (filter === 3) recon = value + ((left + up) >> 1);
      else if (filter === 4) recon = value + paethPredictor(left, up, upLeft);
      pixels[rowStart + x] = recon & 0xff;
    }
    pos += rowBytes;
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    if (colorType === 6) {
      const s = i * 4;
      rgba[o] = pixels[s];
      rgba[o + 1] = pixels[s + 1];
      rgba[o + 2] = pixels[s + 2];
      rgba[o + 3] = pixels[s + 3];
    } else if (colorType === 2) {
      const s = i * 3;
      rgba[o] = pixels[s];
      rgba[o + 1] = pixels[s + 1];
      rgba[o + 2] = pixels[s + 2];
      rgba[o + 3] = 255;
    } else if (colorType === 4) {
      const s = i * 2;
      rgba[o] = pixels[s];
      rgba[o + 1] = pixels[s];
      rgba[o + 2] = pixels[s];
      rgba[o + 3] = pixels[s + 1];
    } else if (colorType === 0) {
      const g = pixels[i];
      rgba[o] = g;
      rgba[o + 1] = g;
      rgba[o + 2] = g;
      rgba[o + 3] = 255;
    } else if (colorType === 3) {
      const idx = pixels[i];
      const s = idx * 3;
      rgba[o] = palette[s];
      rgba[o + 1] = palette[s + 1];
      rgba[o + 2] = palette[s + 2];
      rgba[o + 3] = trns !== null && idx < trns.length ? trns[idx] : 255;
    }
  }
  return { width, height, rgba };
}

// ---------- Pixel analysis ----------

function analyze(rgba, pixelCount) {
  let opaque = true;
  let grey = true;
  const counts = new Map();
  let tooManyColors = false;
  for (let i = 0; i < pixelCount; i++) {
    const o = i * 4;
    const r = rgba[o];
    const g = rgba[o + 1];
    const b = rgba[o + 2];
    const a = rgba[o + 3];
    if (a !== 255) opaque = false;
    if (r !== g || g !== b) grey = false;
    if (!tooManyColors) {
      const key = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
      counts.set(key, (counts.get(key) || 0) + 1);
      if (counts.size > 256) tooManyColors = true;
    }
  }
  return { opaque, grey, colorCounts: tooManyColors ? null : counts };
}

function buildPalette(rgba, pixelCount, colorCounts, byFrequency) {
  const entries = Array.from(colorCounts.entries());
  if (byFrequency) entries.sort((x, y) => y[1] - x[1] || x[0] - y[0]);
  else entries.sort((x, y) => x[0] - y[0]);
  const indexOf = new Map();
  const plte = Buffer.alloc(entries.length * 3);
  const alphas = new Uint8Array(entries.length);
  for (let i = 0; i < entries.length; i++) {
    const key = entries[i][0];
    indexOf.set(key, i);
    plte[i * 3] = (key >>> 24) & 0xff;
    plte[i * 3 + 1] = (key >>> 16) & 0xff;
    plte[i * 3 + 2] = (key >>> 8) & 0xff;
    alphas[i] = key & 0xff;
  }
  let trnsLength = alphas.length;
  while (trnsLength > 0 && alphas[trnsLength - 1] === 255) trnsLength -= 1;
  const trns = trnsLength > 0 ? Buffer.from(alphas.subarray(0, trnsLength)) : null;
  const indices = new Uint8Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    const o = i * 4;
    const key = ((rgba[o] << 24) | (rgba[o + 1] << 16) | (rgba[o + 2] << 8) | rgba[o + 3]) >>> 0;
    indices[i] = indexOf.get(key);
  }
  return { plte, trns, indices };
}

// ---------- Filtering ----------

function filterRowInto(out, outPos, data, rowStart, prevStart, rowBytes, bpp, filter) {
  out[outPos] = filter;
  for (let x = 0; x < rowBytes; x++) {
    const value = data[rowStart + x];
    const left = x >= bpp ? data[rowStart + x - bpp] : 0;
    const up = prevStart >= 0 ? data[prevStart + x] : 0;
    const upLeft = prevStart >= 0 && x >= bpp ? data[prevStart + x - bpp] : 0;
    let pred = 0;
    if (filter === 1) pred = left;
    else if (filter === 2) pred = up;
    else if (filter === 3) pred = (left + up) >> 1;
    else if (filter === 4) pred = paethPredictor(left, up, upLeft);
    out[outPos + 1 + x] = (value - pred) & 0xff;
  }
}

function filterFixed(data, width, height, bpp, filter) {
  const rowBytes = width * bpp;
  const out = Buffer.alloc(height * (1 + rowBytes));
  for (let y = 0; y < height; y++) {
    const rowStart = y * rowBytes;
    const prevStart = y > 0 ? rowStart - rowBytes : -1;
    filterRowInto(out, y * (1 + rowBytes), data, rowStart, prevStart, rowBytes, bpp, filter);
  }
  return out;
}

function filterAdaptive(data, width, height, bpp) {
  const rowBytes = width * bpp;
  const out = Buffer.alloc(height * (1 + rowBytes));
  const scratch = Buffer.alloc(1 + rowBytes);
  for (let y = 0; y < height; y++) {
    const rowStart = y * rowBytes;
    const prevStart = y > 0 ? rowStart - rowBytes : -1;
    let bestFilter = 0;
    let bestScore = Infinity;
    for (let filter = 0; filter <= 4; filter++) {
      filterRowInto(scratch, 0, data, rowStart, prevStart, rowBytes, bpp, filter);
      let score = 0;
      for (let x = 1; x < scratch.length; x++) {
        const v = scratch[x];
        score += v < 128 ? v : 256 - v;
      }
      if (score < bestScore) {
        bestScore = score;
        bestFilter = filter;
      }
    }
    filterRowInto(out, y * (1 + rowBytes), data, rowStart, prevStart, rowBytes, bpp, bestFilter);
  }
  return out;
}

// ---------- Encoding ----------

function buildPng(width, height, colorType, plte, trns, compressed) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const parts = [PNG_SIGNATURE, chunk("IHDR", ihdr)];
  if (plte !== null) parts.push(chunk("PLTE", plte));
  if (trns !== null) parts.push(chunk("tRNS", trns));
  parts.push(chunk("IDAT", compressed));
  parts.push(chunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(parts);
}

function squeezeImage(width, height, rgba) {
  const pixelCount = width * height;
  const info = analyze(rgba, pixelCount);
  const candidates = [];
  if (info.colorCounts !== null) {
    for (const byFrequency of [true, false]) {
      const pal = buildPalette(rgba, pixelCount, info.colorCounts, byFrequency);
      candidates.push({ colorType: 3, data: pal.indices, bpp: 1, plte: pal.plte, trns: pal.trns });
    }
  }
  if (info.grey && info.opaque) {
    const greyData = new Uint8Array(pixelCount);
    for (let i = 0; i < pixelCount; i++) greyData[i] = rgba[i * 4];
    candidates.push({ colorType: 0, data: greyData, bpp: 1, plte: null, trns: null });
  }
  if (info.grey && !info.opaque) {
    const greyaData = new Uint8Array(pixelCount * 2);
    for (let i = 0; i < pixelCount; i++) {
      greyaData[i * 2] = rgba[i * 4];
      greyaData[i * 2 + 1] = rgba[i * 4 + 3];
    }
    candidates.push({ colorType: 4, data: greyaData, bpp: 2, plte: null, trns: null });
  }
  if (info.opaque) {
    const rgbData = new Uint8Array(pixelCount * 3);
    for (let i = 0; i < pixelCount; i++) {
      rgbData[i * 3] = rgba[i * 4];
      rgbData[i * 3 + 1] = rgba[i * 4 + 1];
      rgbData[i * 3 + 2] = rgba[i * 4 + 2];
    }
    candidates.push({ colorType: 2, data: rgbData, bpp: 3, plte: null, trns: null });
  }
  candidates.push({ colorType: 6, data: rgba, bpp: 4, plte: null, trns: null });

  // Stage one: filter every candidate four ways (adaptive per-row choice,
  // fixed Sub, fixed Up, fixed Paeth) and rank the streams by a fast
  // level-6 deflate. Stage two: re-deflate only the three smallest
  // streams at level 9, plus two extra level-9 settings on the winner.
  // The level-6 files stay in the running, since level 6 occasionally
  // beats level 9 on a given stream. Fixed work throughout: the number
  // of streams depends only on the pixels, never on the clock.
  const filterChoices = ["adaptive", 1, 2, 4];
  const trials = [];
  for (const cand of candidates) {
    for (const filter of filterChoices) {
      const filtered =
        filter === "adaptive"
          ? filterAdaptive(cand.data, width, height, cand.bpp)
          : filterFixed(cand.data, width, height, cand.bpp, filter);
      const compressed = zlib.deflateSync(filtered, { level: 6, memLevel: 9 });
      const png = buildPng(width, height, cand.colorType, cand.plte, cand.trns, compressed);
      trials.push({ cand, filtered, png });
    }
  }
  trials.sort((x, y) => x.png.length - y.png.length);
  let best = trials[0].png;
  const finalists = trials.slice(0, 3);
  for (const trial of finalists) {
    const compressed = zlib.deflateSync(trial.filtered, { level: 9, memLevel: 9 });
    const png = buildPng(width, height, trial.cand.colorType, trial.cand.plte, trial.cand.trns, compressed);
    if (png.length < best.length) best = png;
  }
  const winner = finalists[0];
  const extraSettings = [
    { level: 9, memLevel: 8 },
    { level: 9, memLevel: 9, strategy: zlib.constants.Z_FILTERED },
  ];
  for (const settings of extraSettings) {
    const compressed = zlib.deflateSync(winner.filtered, settings);
    const png = buildPng(width, height, winner.cand.colorType, winner.cand.plte, winner.cand.trns, compressed);
    if (png.length < best.length) best = png;
  }
  return best;
}

// ---------- Main ----------

function findRoots() {
  if (fs.existsSync("/input")) return { inputRoot: "/input", outputRoot: "/output" };
  const envInput = process.env.MAKEFUN_INPUT_DIR;
  const envOutput = process.env.MAKEFUN_OUTPUT_DIR;
  if (envInput && envOutput && fs.existsSync(envInput)) {
    return { inputRoot: envInput, outputRoot: envOutput };
  }
  const cwd = process.cwd();
  const pairs = [
    [path.join(cwd, "input"), path.join(cwd, "output")],
    [path.join(cwd, "..", "input"), path.join(cwd, "..", "output")],
    [path.join(cwd, "..", "..", "input"), path.join(cwd, "..", "..", "output")],
  ];
  for (const [inputRoot, outputRoot] of pairs) {
    if (fs.existsSync(inputRoot)) return { inputRoot, outputRoot };
  }
  throw new Error("input directory not found");
}

function main() {
  const { inputRoot, outputRoot } = findRoots();
  const entries = fs
    .readdirSync(inputRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const id of entries) {
    const inputPath = path.join(inputRoot, id, "image.png");
    if (!fs.existsSync(inputPath)) continue;
    const decoded = decodePng(fs.readFileSync(inputPath));
    const png = squeezeImage(decoded.width, decoded.height, decoded.rgba);
    const outDir = path.join(outputRoot, id);
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, "image.png"), png);
  }
}

main();
