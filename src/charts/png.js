// A tiny PNG line-chart renderer with no dependencies: draws into an RGB buffer and encodes it
// with zlib. Used for MMS charts (CHART AAPL). Text is drawn with a built-in 5x7 pixel font.
import zlib from 'node:zlib';

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

export function encodePng(width, height, rgb) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0; // filter: none
    rgb.copy(raw, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

// 5x7 font for the characters charts need.
const FONT = {
  '0': '01110100011001110101110011000101110', '1': '00100011000010000100001000010001110',
  '2': '01110100010000100010001000100011111', '3': '11111000100010000010000011000101110',
  '4': '00010001100101010010111110001000010', '5': '11111100001111000001000011000101110',
  '6': '00110010001000011110100011000101110', '7': '11111000010001000100010000100001000',
  '8': '01110100011000101110100011000101110', '9': '01110100011000101111000010001001100',
  '.': '00000000000000000000000000110001100', '$': '00100011111010001110001011111000100',
  '%': '11000110010001000100010001001100011', '-': '00000000000111000000000000000000000',
  '+': '00000001000010011111001000010000000', ' ': '00000000000000000000000000000000000',
  ':': '00000011000110000000011000110000000', '/': '00000000010001000100010001000000000',
  '(': '00010001000100001000010000010000010', ')': '01000001000001000010000100010001000',
};
for (let i = 0; i < 26; i++) {
  // Letters: a compact generic glyph set (upper case), good enough for tickers and labels.
  const L = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[i];
  FONT[L] = [
    '01110100011000111111100011000110001', '11110100011000111110100011000111110', '01110100011000010000100001000101110',
    '11100100101000110001100011001011100', '11111100001000011110100001000011111', '11111100001000011110100001000010000',
    '01110100011000010111100011000101111', '10001100011000111111100011000110001', '01110001000010000100001000010001110',
    '00111000100001000010000101001001100', '10001100101010011000101001001010001', '10000100001000010000100001000011111',
    '10001110111010110101100011000110001', '10001100011100110101100111000110001', '01110100011000110001100011000101110',
    '11110100011000111110100001000010000', '01110100011000110001101011001001101', '11110100011000111110101001001010001',
    '01111100001000001110000010000111110', '11111001000010000100001000010000100', '10001100011000110001100011000101110',
    '10001100011000110001100010101000100', '10001100011000110101101011010101010', '10001100010101000100010101000110001',
    '10001100010101000100001000010000100', '11111000010001000100010001000011111',
  ][i];
}

function canvas(w, h, bg) {
  const buf = Buffer.alloc(w * h * 3);
  for (let i = 0; i < w * h; i++) buf.set(bg, i * 3);
  const px = (x, y, c) => {
    x = Math.round(x); y = Math.round(y);
    if (x >= 0 && y >= 0 && x < w && y < h) buf.set(c, (y * w + x) * 3);
  };
  const line = (x0, y0, x1, y1, c, thick = 1) => {
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (let i = 0; i <= n; i++) {
      const x = x0 + ((x1 - x0) * i) / n, y = y0 + ((y1 - y0) * i) / n;
      for (let d = 0; d < thick; d++) px(x, y + d, c);
    }
  };
  const text = (s, x, y, c, scale = 2) => {
    for (const ch of String(s).toUpperCase()) {
      const g = FONT[ch] ?? FONT[' '];
      for (let r = 0; r < 7; r++) for (let col = 0; col < 5; col++) {
        if (g[r * 5 + col] === '1') for (let a = 0; a < scale; a++) for (let b = 0; b < scale; b++) px(x + col * scale + a, y + r * scale + b, c);
      }
      x += 6 * scale;
    }
  };
  return { buf, px, line, text };
}

/** Line chart of closes. Returns a PNG buffer. */
export function renderLineChart({ title, points, width = 480, height = 300 }) {
  const BG = [255, 255, 255], AXIS = [200, 204, 212], INK = [30, 34, 42];
  const vals = points.map((p) => p.c);
  const up = vals.at(-1) >= vals[0];
  const LINE = up ? [22, 128, 61] : [200, 40, 40];
  const c = canvas(width, height, BG);
  const L = 70, R = width - 14, T = 44, B = height - 26;
  const min = Math.min(...vals), max = Math.max(...vals), span = max - min || 1;
  const yOf = (v) => B - ((v - min) / span) * (B - T);
  const xOf = (i) => L + (i * (R - L)) / Math.max(points.length - 1, 1);
  c.text(title, 12, 12, INK, 2);
  for (const v of [min, (min + max) / 2, max]) {
    const y = yOf(v);
    c.line(L, y, R, y, AXIS);
    c.text(v >= 1000 ? Math.round(v) : v.toFixed(2), 6, y - 6, INK, 1);
  }
  for (let i = 1; i < points.length; i++) c.line(xOf(i - 1), yOf(vals[i - 1]), xOf(i), yOf(vals[i]), LINE, 2);
  c.text(`${points.length}D`, L, B + 8, INK, 1);
  return encodePng(width, height, c.buf);
}
