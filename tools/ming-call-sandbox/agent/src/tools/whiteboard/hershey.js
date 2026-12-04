// Text as pen strokes, for the call whiteboard (which has no text tool). Letters are traced from
// Hershey Simplex, a single-line plotter font (hershey-futural.json, MIT, from hersheytext 2.0.0).
import { readFileSync } from 'node:fs';

const FONT = JSON.parse(readFileSync(new URL('./hershey-futural.json', import.meta.url), 'utf8')).chars;
const CAP = 21;                      // cap height in font units
const SPACE = { d: '', o: 8 };       // the table starts at '!' (ASCII 33); space is only an advance
const glyph = (ch) => (ch === ' ' ? SPACE : FONT[ch.charCodeAt(0) - 33] || FONT['?'.charCodeAt(0) - 33]);

// "M4,1 L4,22 M4,1 L13,1 16,2 …" -> [[[4,1],[4,22]], [[4,1],[13,1],[16,2], …]]
function glyphPaths(d) {
  const paths = [];
  for (const part of d.split('M').filter(Boolean)) {
    const points = part.replace(/L/g, ' ').trim().split(/\s+/).map((p) => p.split(',').map(Number)).filter((p) => p.length === 2 && !p.some(Number.isNaN));
    if (points.length > 1) paths.push(points);
  }
  return paths;
}

const textWidth = (text, size) => [...text].reduce((w, ch) => w + glyph(ch).o * 2, 0) * (size / CAP);   // o = half the advance

// One line of text with its top-left at (x, y), as polylines.
function textStrokes(text, x, y, size) {
  const k = size / CAP, out = [];
  let cx = x;
  for (const ch of text) {
    const g = glyph(ch);
    for (const path of glyphPaths(g.d || '')) out.push(path.map(([gx, gy]) => [cx + gx * k, y + gy * k]));
    cx += g.o * 2 * k;
  }
  return out;
}

// A label centred on (cx, cy), wrapped onto lines and sized to fit inside w x h.
export function labelStrokes(label, cx, cy, w, h, maxSize = 22) {
  const words = String(label).replace(/\s+/g, ' ').trim().split(' ');
  for (let size = maxSize; size >= 9; size--) {
    const lines = [];
    for (const word of words) {
      const current = lines[lines.length - 1];
      if (current && textWidth(current + ' ' + word, size) <= w) lines[lines.length - 1] = current + ' ' + word;
      else lines.push(word);
    }
    const lineHeight = size * 1.45;
    if (lines.length * lineHeight <= h && lines.every((l) => textWidth(l, size) <= w)) {
      const top = cy - (lines.length * lineHeight) / 2;
      return lines.flatMap((l, i) => textStrokes(l, cx - textWidth(l, size) / 2, top + i * lineHeight, size));
    }
  }
  const short = words.join(' ').slice(0, 14);   // too long for any size: truncate
  return textStrokes(short, cx - textWidth(short, 9) / 2, cy - 7, 9);
}
