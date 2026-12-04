/**
 * Generates the PWA icon set into public/icons/ from a single piece of artwork:
 * a blue gradient tile with two optical lenses and a sparkle — the app's mark.
 *
 * Pure Node (zlib + hand-rolled PNG chunks), no image dependencies, deterministic output:
 *   node scripts/generate-pwa-icons.mjs
 *
 * PNGs are drawn at 4x and box-filtered for clean edges. "maskable" and the Apple
 * touch icon use a full-bleed square with the mark inside the safe zone, because
 * Android/iOS apply their own crop to those.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { deflateSync } from "node:zlib";

const OUT = path.resolve(import.meta.dirname, "..", "public", "icons");
const SS = 4; // supersampling factor

// --- geometry, in unit-square coordinates ---------------------------------
// Two tilted lenses joined by a bridge, arms running off to the sides, and a
// four-point sparkle above the right lens. The group is vertically centred.
const RINGS = [
  { cx: 0.345, cy: 0.625, r: 0.115, hw: 0.026 },
  { cx: 0.655, cy: 0.605, r: 0.115, hw: 0.026 },
];
const STROKES = [
  { ax: 0.480, ay: 0.620, bx: 0.520, by: 0.610, hw: 0.024 }, // bridge
  { ax: 0.215, ay: 0.610, bx: 0.100, by: 0.555, hw: 0.022 }, // left arm
  { ax: 0.785, ay: 0.595, bx: 0.900, by: 0.540, hw: 0.022 }, // right arm
];
const SPARKLE = { cx: 0.775, cy: 0.310, axial: 0.072, diagonal: 0.056 };

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;

function sdRing(x, y, { cx, cy, r, hw }) {
  return Math.abs(Math.hypot(x - cx, y - cy) - r) - hw;
}

function sdSegment(x, y, { ax, ay, bx, by, hw }) {
  const pax = x - ax, pay = y - ay, bax = bx - ax, bay = by - ay;
  const h = clamp((pax * bax + pay * bay) / (bax * bax + bay * bay), 0, 1);
  return Math.hypot(pax - bax * h, pay - bay * h) - hw;
}

function sdRoundRect(x, y, hw, hh, r) {
  const qx = Math.abs(x) - (hw - r), qy = Math.abs(y) - (hh - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

/** Signed distance to the mark: negative inside the white shapes. */
function markSDF(x, y) {
  let d = Infinity;
  for (const ring of RINGS) d = Math.min(d, sdRing(x, y, ring));
  for (const stroke of STROKES) d = Math.min(d, sdSegment(x, y, stroke));
  const dx = x - SPARKLE.cx, dy = y - SPARKLE.cy;
  d = Math.min(d, Math.abs(dx) + Math.abs(dy) - SPARKLE.axial);      // points on the axes
  d = Math.min(d, Math.max(Math.abs(dx), Math.abs(dy)) - SPARKLE.diagonal); // points on the diagonals
  return d;
}

function background(u, v) {
  const t = clamp((u + v) / 2, 0, 1);
  let r = lerp(0x4d, 0x1f, t);
  let g = lerp(0x76, 0x47, t);
  let b = lerp(0xff, 0xd6, t);
  const glow = Math.max(0, 1 - Math.hypot(u - 0.15, v - 0.06) / 0.85);
  const light = 0.1 * glow * glow;
  r += (255 - r) * light;
  g += (255 - g) * light;
  b += (255 - b) * light;
  const shade = 1 - 0.1 * v;
  return [r * shade, g * shade, b * shade];
}

/**
 * @param size output pixels
 * @param radius corner radius of the background in unit coords (0 = full bleed)
 * @param scale mark scale about the canvas centre (< 1 shrinks it)
 */
function renderPng(size, { radius, scale }) {
  const px = 1 / (size * SS);
  const edge = 1.5 * px;
  const rgba = Buffer.alloc(size * size * 4);
  const sub = 1 / SS;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let accA = 0, accR = 0, accG = 0, accB = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const u = (x + (sx + 0.5) * sub) / size;
          const v = (y + (sy + 0.5) * sub) / size;
          const bgInside = radius > 0
            ? -sdRoundRect(u - 0.5, v - 0.5, 0.5, 0.5, radius)
            : Math.min(0.5 - Math.abs(u - 0.5), 0.5 - Math.abs(v - 0.5));
          const bgA = clamp(bgInside / edge + 0.5, 0, 1);
          if (bgA <= 0) continue;
          const [br, bg, bb] = background(u, v);
          // Inverse of the mark's centre-scale transform: canvas point -> design point.
          const markA = clamp(-markSDF(0.5 + (u - 0.5) / scale, 0.5 + (v - 0.5) / scale) / edge + 0.5, 0, 1);
          accR += (br + (255 - br) * markA) * bgA;
          accG += (bg + (255 - bg) * markA) * bgA;
          accB += (bb + (255 - bb) * markA) * bgA;
          accA += bgA;
        }
      }
      const n = SS * SS;
      const alpha = accA / n;
      const i = (y * size + x) * 4;
      rgba[i] = Math.round(alpha > 0 ? accR / accA : 0);
      rgba[i + 1] = Math.round(alpha > 0 ? accG / accA : 0);
      rgba[i + 2] = Math.round(alpha > 0 ? accB / accA : 0);
      rgba[i + 3] = Math.round(alpha * 255);
    }
  }
  return encodePng(size, rgba);
}

// --- minimal PNG encoder (8-bit RGBA, no dependencies) ---------------------
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function encodePng(size, rgba) {
  const stride = 1 + size * 4;
  const raw = Buffer.alloc(size * stride);
  for (let y = 0; y < size; y++) {
    raw[y * stride] = 0; // filter: none
    rgba.copy(raw, y * stride + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // colour type: RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Vector twin of the raster artwork, for crisp favicons and manifest "any" icons. */
const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="Prompt Gen">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4d76ff"/><stop offset="1" stop-color="#1f47d6"/></linearGradient></defs>
  <rect width="512" height="512" rx="102" fill="url(#g)"/>
  <g fill="none" stroke="#fff" stroke-linecap="round">
    <circle cx="177" cy="320" r="59" stroke-width="27"/>
    <circle cx="335" cy="310" r="59" stroke-width="27"/>
    <path d="M246 317 266 312" stroke-width="25"/>
    <path d="M110 312 51 284" stroke-width="22"/>
    <path d="M402 305 461 276" stroke-width="22"/>
  </g>
  <g fill="#fff">
    <path d="M397 122 434 159 397 196 360 159Z"/>
    <rect x="368" y="130" width="58" height="58"/>
  </g>
</svg>
`;

const FILES = [
  ["icon-192x192.png", renderPng(192, { radius: 0.2, scale: 1 })],
  ["icon-512x512.png", renderPng(512, { radius: 0.2, scale: 1 })],
  ["icon-maskable-512x512.png", renderPng(512, { radius: 0, scale: 0.72 })],
  ["apple-touch-icon.png", renderPng(180, { radius: 0, scale: 0.76 })],
  ["favicon-32x32.png", renderPng(32, { radius: 0.22, scale: 1 })],
];

await mkdir(OUT, { recursive: true });
for (const [name, bytes] of FILES) {
  if (bytes.subarray(0, 4).toString("latin1") !== "\x89PNG") throw new Error(`${name} is not a PNG`);
  await writeFile(path.join(OUT, name), bytes);
  console.log(`\u2193 ${name} (${bytes.length} bytes)`);
}
await writeFile(path.join(OUT, "icon.svg"), ICON_SVG);
console.log("\u2193 icon.svg");
