import { makeCanvas, clamp } from './cv/ops.js';
import { pad4, glyphUrl, rawUrl } from './cv/evaluate.js';

const DATA_BASE = (import.meta.env.BASE_URL || './') + 'data/';

let cache = null;
let indexByChar = null;

export async function loadChars() {
  if (cache) return cache;
  const res = await fetch(`${DATA_BASE}chars.json`);
  if (!res.ok) throw new Error('字库加载失败');
  const data = await res.json();
  cache = data.chars;
  indexByChar = new Map();
  for (const c of cache) if (!indexByChar.has(c.char)) indexByChar.set(c.char, c.i);
  return cache;
}

export function allChars() { return cache || []; }
export function firstIndexOfChar(ch) { return indexByChar ? indexByChar.get(ch) : null; }
export { pad4, glyphUrl, rawUrl };

const glyphUrlCache = new Map();
/** Black strokes on transparent paper, for printing and previews. */
export async function glyphInkDataUrl(index) {
  if (glyphUrlCache.has(index)) return glyphUrlCache.get(index);
  const p = (async () => {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.decoding = 'async';
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = glyphUrl(index);
    });
    const c = makeCanvas(256, 256);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, 256, 256);
    const d = ctx.getImageData(0, 0, 256, 256);
    const out = ctx.createImageData(256, 256);
    for (let i = 0, j = 0; i < d.data.length; i += 4, j += 4) {
      const a = d.data[i];
      out.data[j] = 20; out.data[j + 1] = 16; out.data[j + 2] = 12;
      out.data[j + 3] = a;
    }
    ctx.putImageData(out, 0, 0);
    return c.toDataURL('image/png');
  })();
  glyphUrlCache.set(index, p);
  return p;
}

export function sheetStartOptions(count) {
  const chars = allChars();
  const maxStart = Math.max(0, chars.length - count);
  const step = 1;
  const out = [];
  for (let s = 0; s <= maxStart; s += step) {
    out.push({ value: s, label: `${s + 1}. ${chars[s].char} · ${chars.slice(s, s + 6).map((c) => c.char).join('')}` });
  }
  return out;
}

export function sheetTitle(start, count) {
  const chars = allChars();
  const seg = chars.slice(start, start + count);
  const head = seg.slice(0, 10).map((c) => c.char).join('');
  return `第 ${Math.floor(start / count) + 1} 张 · ${head}${seg.length > 10 ? '…' : ''}`;
}

export function sheetRangeLabel(start, count) {
  return `第 ${start + 1}–${start + count} 字`;
}

export function scoreClass(score) {
  if (score == null) return '';
  return score >= 80 ? 'good' : score >= 65 ? 'mid' : 'low';
}

export function fmtDate(ts) {
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const pad = (n) => String(n).padStart(2, '0');
  if (sameDay) return `今天 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export { clamp };
