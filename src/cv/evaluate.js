// Per-cell scoring against the locally stored 曹全碑 glyphs.
// The rubric is the one agreed in the design doc:
//   结体 40% · 笔画 35% · 布白 25%
// Every number below is a starting point meant to be calibrated with real
// practice photos — the rule thresholds live here, not scattered in the UI.

import {
  makeCanvas, grayFromCanvas, boxBlur, percentile, connectedComponents,
  distanceTransform, skeletonize, clamp,
} from './ops.js';
import { cellRect } from '../sheet.js';

const DATA_BASE = (import.meta.env.BASE_URL || './') + 'data/';
const GLYPH_SIZE = 256;
const glyphCache = new Map();

export function pad4(n) { return String(n).padStart(4, '0'); }
export function glyphUrl(index) { return `${DATA_BASE}glyphs/${pad4(index)}.png`; }
export function rawUrl(index) { return `${DATA_BASE}raw/${pad4(index)}.webp`; }

export function loadGlyphImage(index) {
  if (glyphCache.has(index)) return glyphCache.get(index);
  const p = new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`glyph ${index} failed to load`));
    img.src = glyphUrl(index);
  });
  glyphCache.set(index, p);
  return p;
}

function maskFromImage(img, w, h) {
  const c = makeCanvas(w, h);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  const m = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < d.length; i += 4, j++) m[j] = d[i] > 120 ? 1 : 0;
  return m;
}

function bbox(mask, w, h) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1, area = 0, sx = 0, sy = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      area++;
      sx += x; sy += y;
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
  }
  if (!area) return null;
  return { x0, y0, x1, y1, w: x1 - x0 + 1, h: y1 - y0 + 1, area, cx: sx / area, cy: sy / area };
}

/** Crop to bbox and scale into a size×size square, centred. */
function normalize(mask, w, h, box, size = 160, fill = 0.86) {
  const src = makeCanvas(w, h);
  const sctx = src.getContext('2d', { willReadFrequently: true });
  const id = sctx.createImageData(w, h);
  for (let i = 0, j = 0; i < w * h; i++, j += 4) {
    const v = mask[i] ? 255 : 0;
    id.data[j] = id.data[j + 1] = id.data[j + 2] = v;
    id.data[j + 3] = 255;
  }
  sctx.putImageData(id, 0, 0);

  const dst = makeCanvas(size, size);
  const dctx = dst.getContext('2d', { willReadFrequently: true });
  dctx.fillStyle = '#000';
  dctx.fillRect(0, 0, size, size);
  const s = (size * fill) / Math.max(box.w, box.h);
  const dw = box.w * s, dh = box.h * s;
  dctx.imageSmoothingEnabled = true;
  dctx.imageSmoothingQuality = 'high';
  dctx.drawImage(src, box.x0, box.y0, box.w, box.h, (size - dw) / 2, (size - dh) / 2, dw, dh);
  const out = dctx.getImageData(0, 0, size, size).data;
  const m = new Uint8Array(size * size);
  for (let i = 0, j = 0; i < m.length; i++, j += 4) m[i] = out[j] > 120 ? 1 : 0;
  return m;
}

function shiftIoU(a, b, size, dx, dy) {
  let inter = 0, uni = 0;
  for (let y = 0; y < size; y++) {
    const by = y - dy;
    for (let x = 0; x < size; x++) {
      const av = a[y * size + x];
      const bv = (by >= 0 && by < size && x - dx >= 0 && x - dx < size) ? b[by * size + x - dx] : 0;
      if (av && bv) inter++;
      if (av || bv) uni++;
    }
  }
  return uni ? inter / uni : 0;
}

function bestIoU(a, b, size) {
  let best = 0, bx = 0, by = 0;
  for (let dy = -4; dy <= 4; dy += 2) {
    for (let dx = -4; dx <= 4; dx += 2) {
      const v = shiftIoU(a, b, size, dx, dy);
      if (v > best) { best = v; bx = dx; by = dy; }
    }
  }
  return { iou: best, dx: bx, dy: by };
}

function coverage(refMask, userDt, size, radius) {
  let n = 0, hit = 0;
  for (let i = 0; i < size * size; i++) {
    if (!refMask[i]) continue;
    n++;
    if (userDt[i] <= radius) hit++;
  }
  return n ? hit / n : 0;
}

function outsideRatio(userMask, refDt, size, radius) {
  let n = 0, out = 0;
  for (let i = 0; i < size * size; i++) {
    if (!userMask[i]) continue;
    n++;
    if (refDt[i] > radius) out++;
  }
  return n ? out / n : 0;
}

function mass3x3(mask, w, box) {
  const m = new Float32Array(9);
  let total = 0;
  const cw = box.w / 3, ch = box.h / 3;
  for (let y = box.y0; y <= box.y1; y++) {
    for (let x = box.x0; x <= box.x1; x++) {
      if (!mask[y * w + x]) continue;
      const gx = clamp(((x - box.x0) / cw) | 0, 0, 2);
      const gy = clamp(((y - box.y0) / ch) | 0, 0, 2);
      m[gy * 3 + gx]++;
      total++;
    }
  }
  if (total) for (let i = 0; i < 9; i++) m[i] /= total;
  return m;
}

function massDiff(a, b) {
  let s = 0;
  for (let i = 0; i < 9; i++) s += Math.abs(a[i] - b[i]);
  return s / 2;
}

function strokeWidth(mask, w, h) {
  const skel = skeletonize(mask, w, h);
  let len = 0, area = 0;
  for (let i = 0; i < w * h; i++) { if (skel[i]) len++; if (mask[i]) area++; }
  return area / Math.max(8, len);
}

function regionName(nx, ny) {
  const v = ny < 0.4 ? '上' : ny > 0.6 ? '下' : '';
  const h = nx < 0.4 ? '左' : nx > 0.6 ? '右' : '';
  if (v && h) return `${h}${v}`;
  if (v) return v;
  if (h) return h;
  return '中间';
}

function regionShort(nx, ny) {
  const v = ny < 0.4 ? '上' : ny > 0.6 ? '下' : '';
  const h = nx < 0.4 ? '左' : nx > 0.6 ? '右' : '';
  return `${h}${v}` || '中部';
}

export function thresholdInk(gray, w, h) {
  const bg = boxBlur(gray, w, h, 10);
  const paper = percentile(gray, 85);
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const t = Math.min(bg[i] * 0.68, 170, paper * 0.78);
    mask[i] = gray[i] < t ? 1 : 0;
  }
  // drop specks smaller than ~10px
  const { labels, stats } = connectedComponents(mask, w, h);
  const keep = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const l = labels[i];
    if (l && stats[l - 1].area >= 10) keep[i] = 1;
  }
  return keep;
}

export async function analyzeCell(cellCanvas, refImg, meta) {
  const S = 200;
  const c = makeCanvas(S, S);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, S, S);
  const scale = Math.min(S / cellCanvas.width, S / cellCanvas.height);
  const dw = cellCanvas.width * scale, dh = cellCanvas.height * scale;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(cellCanvas, (S - dw) / 2, (S - dh) / 2, dw, dh);

  const { g } = grayFromCanvas(c);
  const ink = thresholdInk(g, S, S);
  const inkBox = bbox(ink, S, S);

  const refCanvas = makeCanvas(S, S);
  const rctx = refCanvas.getContext('2d', { willReadFrequently: true });
  rctx.fillStyle = '#000';
  rctx.fillRect(0, 0, S, S);
  const rs = S * 0.86;
  rctx.drawImage(refImg, (S - rs) / 2, (S - rs) / 2, rs, rs);
  const refData = rctx.getImageData(0, 0, S, S).data;
  const ref = new Uint8Array(S * S);
  for (let i = 0, j = 0; i < ref.length; i++, j += 4) ref[i] = refData[j] > 120 ? 1 : 0;
  const refBox = bbox(ref, S, S);

  if (!inkBox) {
    return {
      empty: true, score: null, subs: null, inkBox: null, refBox,
      ink, ref, issues: [], verdict: '这一格还没写',
    };
  }

  const userMask = ink, userBox = inkBox;
  const userNorm = normalize(ink, S, S, userBox);
  const refNorm = normalize(ref, S, S, refBox);
  const { iou } = bestIoU(userNorm, refNorm, 160);

  const userDtN = distanceTransform(userNorm, 160, 160);
  const refDtN = distanceTransform(refNorm, 160, 160);
  const coverN = coverage(refNorm, userDtN, 160, 2.5);
  const extraN = outsideRatio(userNorm, refDtN, 160, 4);
  const refSkel = skeletonize(refNorm, 160, 160);
  let skelN = 0, skelHit = 0;
  for (let i = 0; i < 160 * 160; i++) {
    if (!refSkel[i]) continue;
    skelN++;
    if (userDtN[i] <= 3) skelHit++;
  }
  const continuity = skelN ? skelHit / skelN : 0;

  // cell-space differences (for localisation)
  const userDtC = distanceTransform(userMask, S, S);
  const refDtC = distanceTransform(ref, S, S);
  let missN = 0, missX = 0, missY = 0, refN = 0;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const i = y * S + x;
    if (!ref[i]) continue;
    refN++;
    if (userDtC[i] > 4) { missN++; missX += x; missY += y; }
  }
  let extraN2 = 0, extraX = 0, extraY = 0;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const i = y * S + x;
    if (!userMask[i]) continue;
    if (refDtC[i] > 5) { extraN2++; extraX += x; extraY += y; }
  }
  const missFrac = refN ? missN / refN : 0;
  const extraFrac = userBox.area ? extraN2 / userBox.area : 0;
  const missC = missN ? { x: missX / missN / S, y: missY / missN / S } : null;
  const extraC = extraN2 ? { x: extraX / extraN2 / S, y: extraY / extraN2 / S } : null;

  const dx = (userBox.cx - refBox.cx) / S;
  const dy = (userBox.cy - refBox.cy) / S;
  const sizeRatio = Math.max(userBox.w, userBox.h) / Math.max(refBox.w, refBox.h);
  const aspectUser = userBox.w / userBox.h;
  const aspectRef = refBox.w / refBox.h;
  const wUser = strokeWidth(userNorm, 160, 160);
  const wRef = strokeWidth(refNorm, 160, 160);
  const widthRatio = wUser / Math.max(0.1, wRef);

  const mu = mass3x3(userMask, S, userBox);
  const mr = mass3x3(ref, S, refBox);
  const mdiff = massDiff(mu, mr);
  let worst = 0, worstI = 4;
  for (let i = 0; i < 9; i++) if (Math.abs(mu[i] - mr[i]) > worst) { worst = Math.abs(mu[i] - mr[i]); worstI = i; }

  const offsetSim = 1 - clamp(Math.hypot(dx, dy) / 0.2, 0, 1);
  const sizeSim = 1 - clamp(Math.abs(sizeRatio - 1) / 0.45, 0, 1);
  const aspectSim = 1 - clamp(Math.abs(aspectUser - aspectRef) / 0.8, 0, 1);
  const structure = 100 * (0.44 * iou + 0.22 * offsetSim + 0.16 * sizeSim + 0.18 * aspectSim);
  const strokes = 100 * (0.4 * coverN + 0.16 * (1 - extraN) + 0.2 * clamp(Math.min(widthRatio, 1 / widthRatio), 0, 1) + 0.24 * continuity);
  const whitespace = 100 * clamp(1 - 1.05 * mdiff, 0, 1);
  const total = clamp(Math.round(0.4 * structure + 0.35 * strokes + 0.25 * whitespace), 1, 100);

  const issues = [];
  if (missFrac > 0.16) {
    issues.push({ type: 'missing', sev: missFrac * 2.2, region: missC,
      text: `有笔画没落到范字上，${missC ? regionName(missC.x, missC.y) : '中部'}一带缺墨`, short: '笔画有缺' });
  }
  if (extraFrac > 0.14) {
    issues.push({ type: 'extra', sev: extraFrac * 2,
      region: extraC, text: `${extraC ? regionName(extraC.x, extraC.y) : '外侧'}多出了墨，注意收笔`, short: '出锋偏多' });
  }
  if (dx < -0.05) issues.push({ type: 'offset', sev: Math.abs(dx) * 5, region: null, text: '整体偏左，往右挪一点更贴原碑', short: '重心偏左' });
  if (dx > 0.05) issues.push({ type: 'offset', sev: dx * 5, region: null, text: '整体偏右，往左收一点更贴原碑', short: '重心偏右' });
  if (dy < -0.05) issues.push({ type: 'offset', sev: Math.abs(dy) * 5, region: null, text: '整体偏上，把字往下压一点', short: '重心偏上' });
  if (dy > 0.05) issues.push({ type: 'offset', sev: dy * 5, region: null, text: '整体偏下，把字往上提一点', short: '重心偏下' });
  if (sizeRatio > 1.16) issues.push({ type: 'size', sev: (sizeRatio - 1) * 3, region: null, text: '字形偏大，撑满了格子；隶书要留出四周的呼吸', short: '字形偏大' });
  if (sizeRatio < 0.84) issues.push({ type: 'size', sev: (1 - sizeRatio) * 3, region: null, text: '字形偏小，再放开一点写', short: '字形偏小' });
  if (widthRatio > 1.32) issues.push({ type: 'weight', sev: (widthRatio - 1) * 2.4, region: null, text: '用笔偏重，笔画糊在一起；试着提起来一点', short: '用笔偏重' });
  if (widthRatio < 0.7) issues.push({ type: 'weight', sev: (1 - widthRatio) * 2.4, region: null, text: '用笔偏轻，墨没有压住，横画容易飘', short: '用笔偏轻' });
  if (worst > 0.16 && mdiff > 0.1) {
    const gx = worstI % 3, gy = (worstI / 3) | 0;
    const nm = ['左上', '上', '右上', '左', '中', '右', '左下', '下', '右下'][worstI];
    issues.push({ type: 'space', sev: worst * 2, region: { x: (gx + 0.5) / 3, y: (gy + 0.5) / 3 },
      text: `${nm}偏${mu[worstI] > mr[worstI] ? '密' : '空'}，留白不均`, short: '留白不均' });
  }
  issues.sort((a, b) => b.sev - a.sev);
  const top = issues.slice(0, total < 68 ? 2 : 3);

  const verdict = total >= 80 ? '结构贴近原碑' : (top[0]?.short || '整体平稳');
  const positive = total >= 76 ? '结构和原碑贴得近，这一遍值得保留。' : null;

  const region = (top[0]?.region) || (missFrac > extraFrac && missC ? missC : extraC) || { x: 0.5, y: 0.5 };

  return {
    empty: false, score: total,
    subs: { structure: Math.round(structure), strokes: Math.round(strokes), whitespace: Math.round(whitespace) },
    metrics: {
      iou, coverN, extraN, continuity, missFrac, extraFrac, dx, dy,
      sizeRatio, widthRatio, mdiff, worst, worstI, aspectRef,
    },
    issues: top, verdict, positive, region,
    ink, ref, userBox, refBox, S,
  };
}

export function cropCell(sourceCanvas, rect, outSize = 420) {
  const c = makeCanvas(outSize, outSize);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  // Preserve the cell's aspect ratio inside the square output.
  const s = Math.min(outSize / rect.w, outSize / rect.h);
  const dw = rect.w * s, dh = rect.h * s;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, outSize, outSize);
  ctx.drawImage(sourceCanvas, rect.x, rect.y, rect.w, rect.h, (outSize - dw) / 2, (outSize - dh) / 2, dw, dh);
  return c;
}

export async function analyzePage(warpCanvas, sheet, chars, onProgress = () => {}) {
  const cells = [];
  const count = Math.max(0, Math.min(sheet.count, chars.length - sheet.start));
  for (let i = 0; i < count; i++) {
    const rect = cellRect(count, i);
    const cellCanvas = cropCell(warpCanvas, rect, 420);
    const meta = chars[sheet.start + i];
    let res;
    try {
      const img = await loadGlyphImage(meta.i);
      res = await analyzeCell(cellCanvas, img, meta);
    } catch (e) {
      res = { empty: true, score: null, subs: null, issues: [], verdict: '范字加载失败' };
    }
    cells.push({ i, meta, rect, ...res });
    onProgress((i + 1) / count);
    // let the UI paint between cells
    await new Promise((r) => setTimeout(r, 0));
  }

  const scored = cells.filter((c) => !c.empty && c.score != null);
  const total = scored.length ? Math.round(scored.reduce((s, c) => s + c.score, 0) / scored.length) : 0;
  const good = scored.filter((c) => c.score >= 80).length;
  const mid = scored.filter((c) => c.score >= 65 && c.score < 80).length;
  const bad = scored.filter((c) => c.score < 65).length;

  const noted = scored
    .filter((c) => c.score < 80)
    .sort((a, b) => a.score - b.score)
    .slice(0, 6);

  return { cells, scored: scored.length, empty: cells.length - scored.length, total, good, mid, bad, noted };
}
