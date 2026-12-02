import { makeCanvas, fitCanvas, grayFromCanvas, boxBlur, percentile, connectedComponents } from './cv/ops.js';

/** Detect likely handwritten-character regions without recognizing the text. */
export async function detectCharacterBoxes(source) {
  const work = fitCanvas(source, 1000);
  const { g, w, h } = grayFromCanvas(work);
  const bg = boxBlur(g, w, h, Math.max(8, Math.round(Math.min(w, h) * 0.014)));
  const paper = percentile(g, 0.82);
  const frameBoxes = detectGridFrames(g, w, h, paper);
  if (frameBoxes.length >= 2 && frameBoxes.length <= 50) {
    const sx = source.width / w, sy = source.height / h;
    return frameBoxes.map((b) => ({ x: b.x * sx, y: b.y * sy, w: b.w * sx, h: b.h * sy }));
  }
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i++) {
    const threshold = Math.min(bg[i] * 0.72, paper * 0.8, 190);
    mask[i] = g[i] < threshold ? 1 : 0;
  }

  removeLongRules(mask, w, h);
  const projected = segmentByProjections(mask, w, h);
  if (projected.length >= 2 && projected.length <= 50) {
    const sx = source.width / w, sy = source.height / h;
    return projected.map((b) => ({ x: b.x * sx, y: b.y * sy, w: b.w * sx, h: b.h * sy }));
  }
  const { stats } = connectedComponents(mask, w, h);
  const minSide = Math.min(w, h);
  const minArea = Math.max(8, Math.round(w * h * 0.000012));
  const pieces = stats.filter((s) => {
    if (s.area < minArea) return false;
    if (s.w > w * 0.72 || s.h > h * 0.72) return false;
    if (s.w < 2 || s.h < 2) return false;
    return true;
  });
  if (!pieces.length) return [];

  const gap = Math.max(8, minSide * 0.018);
  const clusters = clusterPieces(pieces, gap);
  let boxes = clusters
    .filter((b) => b.area >= minArea * 2 || (b.w > minSide * 0.035 && b.h > minSide * 0.035))
    .filter((b) => b.w < w * 0.62 && b.h < h * 0.62)
    .map((b) => padBox(b, w, h, Math.max(6, Math.min(b.w, b.h) * 0.11)));

  boxes = removeDuplicates(boxes);
  boxes = attachNearbyFragments(boxes, pieces, gap, w, h);
  const sx = source.width / w, sy = source.height / h;
  return boxes
    .map((b) => ({ x: b.x * sx, y: b.y * sy, w: b.w * sx, h: b.h * sy }))
    .filter((b) => b.w >= source.width * 0.025 && b.h >= source.height * 0.018)
    .slice(0, 80);
}

export function orderBoxes(boxes, mode = 'horizontal') {
  const copy = boxes.map((box) => ({ ...box }));
  if (mode === 'vertical') {
    const medianW = median(copy.map((b) => b.w)) || 1;
    const columns = groupAxis(copy, (b) => b.x + b.w / 2, medianW * 0.58, true);
    columns.sort((a, b) => centerX(b) - centerX(a));
    return columns.flatMap((column) => column.sort((a, b) => a.y - b.y));
  }
  const medianH = median(copy.map((b) => b.h)) || 1;
  const rows = groupAxis(copy, (b) => b.y + b.h / 2, medianH * 0.58, false);
  rows.sort((a, b) => centerY(a) - centerY(b));
  return rows.flatMap((row) => row.sort((a, b) => a.x - b.x));
}

export function composeReviewSheet(source, boxes, mode = 'horizontal') {
  const ordered = orderBoxes(boxes, mode).slice(0, 50);
  const cols = ordered.length <= 12 ? 3 : ordered.length <= 32 ? 4 : 5;
  const cell = cols === 5 ? 250 : 280;
  const gap = 18;
  const margin = 42;
  const headerH = 150;
  const originalH = 460;
  const rows = Math.ceil(ordered.length / cols);
  const width = margin * 2 + cols * cell + (cols - 1) * gap;
  const height = headerH + originalH + 42 + rows * cell + Math.max(0, rows - 1) * gap + margin;
  const canvas = makeCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f7f1e5';
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = '#1c1714';
  ctx.font = '700 34px "Songti SC", serif';
  ctx.fillText('书法陪练 · 待点评字页', margin, 54);
  ctx.fillStyle = '#786955';
  ctx.font = '22px "Songti SC", serif';
  ctx.fillText(`共 ${ordered.length} 字 · 编号与下方单字一一对应`, margin, 94);
  ctx.font = '18px "Songti SC", serif';
  ctx.fillText('请先识字，再按《曹全碑》的隶书风格逐字评价。', margin, 126);

  const originalRect = containRect(source.width, source.height, width - margin * 2, originalH - 20);
  const ox = margin + (width - margin * 2 - originalRect.w) / 2;
  const oy = headerH + (originalH - 20 - originalRect.h) / 2;
  ctx.fillStyle = '#fffdf7';
  ctx.fillRect(margin, headerH, width - margin * 2, originalH - 20);
  ctx.drawImage(source, ox, oy, originalRect.w, originalRect.h);
  ctx.strokeStyle = '#cdbfa7';
  ctx.lineWidth = 2;
  ctx.strokeRect(margin, headerH, width - margin * 2, originalH - 20);

  const gridTop = headerH + originalH + 22;
  ordered.forEach((box, i) => {
    const col = i % cols, row = Math.floor(i / cols);
    const x = margin + col * (cell + gap), y = gridTop + row * (cell + gap);
    ctx.fillStyle = '#fffdf7';
    ctx.fillRect(x, y, cell, cell);
    ctx.strokeStyle = '#cdbfa7';
    ctx.strokeRect(x, y, cell, cell);
    const pad = 20;
    const fit = containRect(box.w, box.h, cell - pad * 2, cell - pad * 2);
    ctx.drawImage(source, box.x, box.y, box.w, box.h, x + (cell - fit.w) / 2, y + (cell - fit.h) / 2, fit.w, fit.h);
    ctx.fillStyle = '#a53126';
    ctx.beginPath();
    ctx.arc(x + 27, y + 27, 21, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fffdf7';
    ctx.font = '700 20px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(i + 1), x + 27, y + 28);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  });
  return { canvas, ordered };
}

export function reviewPrompt(count) {
  return `你是一位研究汉隶《曹全碑》的书法老师。\n\n我上传的是一张经过整理的练字页：上方有原始整页，下方有 ${count} 个带编号的单字。请按编号逐字分析，不要漏字，也不要根据《曹全碑》原文顺序猜字。\n\n第一步：识别每个编号对应的汉字。不能确定时请给出 2—3 个候选并标注“不确定”。\n\n第二步：逐字评价：\n1. 结体：部件比例、重心、长宽关系；\n2. 笔画形态：横竖撇捺、转折、波磔和收笔；\n3. 布白：内部疏密和外围留白；\n4. 曹全碑风格：是否扁方、舒展、古拙、厚重。\n\n如果《曹全碑》中有这个字，请与原碑同字比较；如果没有，请明确写“原碑无同字，仅按曹全碑整体风格评价”，不要虚构碑字。\n\n每个编号输出：识别结果、识别把握、一个值得保留之处、一个最需要修改之处、下一遍具体怎么写，以及结体/笔画/布白/曹碑风格四项分数和总分。只评价静态照片可见内容，不声称判断笔顺、中锋、提按过程或气韵。`;
}

function segmentByProjections(mask, w, h) {
  const horizontal = projectionPass(mask, w, h, true);
  const vertical = projectionPass(mask, w, h, false);
  const candidates = [horizontal, vertical].filter((list) => list.length >= 2 && list.length <= 50);
  if (!candidates.length) return [];
  candidates.sort((a, b) => projectionScore(a) - projectionScore(b));
  return candidates[0];
}
function projectionPass(mask, w, h, horizontal) {
  const primaryLength = horizontal ? h : w;
  const secondaryLength = horizontal ? w : h;
  const primary = new Uint32Array(primaryLength);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (mask[y * w + x]) primary[horizontal ? y : x]++;
  }
  const primaryRuns = activeRuns(primary, 2, Math.max(8, Math.min(w, h) * .023));
  const boxes = [];
  for (const run of primaryRuns) {
    if (run.end - run.start < Math.min(w, h) * .035) continue;
    const secondary = new Uint32Array(secondaryLength);
    if (horizontal) {
      for (let y = run.start; y < run.end; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) secondary[x]++;
    } else {
      for (let x = run.start; x < run.end; x++) for (let y = 0; y < h; y++) if (mask[y * w + x]) secondary[y]++;
    }
    const bandSize = run.end - run.start;
    const secondaryRuns = activeRuns(secondary, 1, Math.max(9, bandSize * .26));
    for (const sec of secondaryRuns) {
      const rough = horizontal
        ? { x: sec.start, y: run.start, w: sec.end - sec.start, h: bandSize }
        : { x: run.start, y: sec.start, w: bandSize, h: sec.end - sec.start };
      const tight = tightInkBox(mask, w, h, rough);
      if (!tight) continue;
      if (tight.w < Math.min(w, h) * .028 || tight.h < Math.min(w, h) * .028) continue;
      const pad = Math.max(6, Math.min(tight.w, tight.h) * .12);
      boxes.push(padBox({ ...tight, area: tight.area }, w, h, pad));
    }
  }
  return removeDuplicates(boxes);
}
function activeRuns(values, minCount, mergeGap) {
  const raw = [];
  let start = -1;
  for (let i = 0; i <= values.length; i++) {
    const active = i < values.length && values[i] >= minCount;
    if (active && start < 0) start = i;
    if (!active && start >= 0) { raw.push({ start, end: i }); start = -1; }
  }
  const merged = [];
  for (const run of raw) {
    const last = merged[merged.length - 1];
    if (last && run.start - last.end <= mergeGap) last.end = run.end;
    else merged.push({ ...run });
  }
  return merged;
}
function tightInkBox(mask, w, h, rough) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1, area = 0;
  const rx1 = Math.min(w, Math.ceil(rough.x + rough.w));
  const ry1 = Math.min(h, Math.ceil(rough.y + rough.h));
  for (let y = Math.max(0, Math.floor(rough.y)); y < ry1; y++) for (let x = Math.max(0, Math.floor(rough.x)); x < rx1; x++) {
    if (!mask[y * w + x]) continue;
    area++; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  return area ? { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1, area } : null;
}
function projectionScore(boxes) {
  if (!boxes.length) return 1e9;
  const shape = boxes.reduce((sum, b) => sum + Math.abs(Math.log(Math.max(.01, b.w / b.h))), 0) / boxes.length;
  const areas = boxes.map((b) => b.w * b.h);
  const med = median(areas) || 1;
  const sizeVariance = areas.reduce((sum, a) => sum + Math.min(2, Math.abs(a - med) / med), 0) / boxes.length;
  return shape + sizeVariance * .3;
}

function detectGridFrames(gray, w, h, paper) {
  const soft = new Uint8Array(w * h);
  const cut = Math.min(244, paper - 7);
  for (let i = 0; i < soft.length; i++) soft[i] = gray[i] < cut ? 1 : 0;
  // Join antialiased one-pixel gaps in pale printed rules.
  const joined = new Uint8Array(soft.length);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    if (soft[i] || soft[i - 1] || soft[i + 1] || soft[i - w] || soft[i + w]) joined[i] = 1;
  }
  const { stats } = connectedComponents(joined, w, h);
  const minSide = Math.min(w, h);
  const candidates = stats.filter((s) => {
    const ratio = s.w / s.h;
    const fill = s.area / Math.max(1, s.w * s.h);
    return s.w >= minSide * .13 && s.h >= minSide * .13
      && s.w <= w * .55 && s.h <= h * .55
      && ratio >= .55 && ratio <= 1.8
      && fill >= .008 && fill <= .18;
  });
  if (candidates.length < 2) return [];
  const sizes = candidates.map((s) => Math.sqrt(s.w * s.h));
  const typical = median(sizes);
  const similar = candidates.filter((s) => {
    const size = Math.sqrt(s.w * s.h);
    return size > typical * .68 && size < typical * 1.45;
  });
  const darkCut = Math.min(190, paper * .8);
  const occupied = similar.filter((s) => {
    const insetX = Math.max(4, Math.round(s.w * .06));
    const insetY = Math.max(4, Math.round(s.h * .06));
    let dark = 0;
    for (let y = s.y + insetY; y < s.y + s.h - insetY; y += 2) {
      for (let x = s.x + insetX; x < s.x + s.w - insetX; x += 2) {
        if (gray[y * w + x] < darkCut) dark++;
      }
    }
    return dark >= Math.max(12, s.w * s.h * .00035);
  });
  const expanded = expandFrameLattice(occupied, gray, w, h, darkCut);
  return removeDuplicates(expanded.map((s) => {
    const inset = Math.max(3, Math.min(s.w, s.h) * .025);
    return { x: s.x + inset, y: s.y + inset, w: s.w - inset * 2, h: s.h - inset * 2, area: s.area || 1 };
  }));
}

function expandFrameLattice(frames, gray, w, h, darkCut) {
  if (frames.length < 3) return frames;
  const typicalW = median(frames.map((s) => s.w));
  const typicalH = median(frames.map((s) => s.h));
  const xGroups = groupValues(frames.map((s) => s.x + s.w / 2), typicalW * .4);
  const yGroups = groupValues(frames.map((s) => s.y + s.h / 2), typicalH * .4);
  if (xGroups.length < 2 || yGroups.length < 2 || xGroups.length * yGroups.length > 50) return frames;
  const out = [...frames];
  for (const cx of xGroups) for (const cy of yGroups) {
    if (out.some((s) => Math.abs(s.x + s.w / 2 - cx) < typicalW * .35 && Math.abs(s.y + s.h / 2 - cy) < typicalH * .35)) continue;
    const x = Math.max(0, cx - typicalW / 2), y = Math.max(0, cy - typicalH / 2);
    const candidate = { x, y, w: Math.min(typicalW, w - x), h: Math.min(typicalH, h - y), area: 1 };
    let dark = 0;
    const insetX = candidate.w * .08, insetY = candidate.h * .08;
    for (let yy = Math.round(y + insetY); yy < y + candidate.h - insetY; yy += 2) {
      for (let xx = Math.round(x + insetX); xx < x + candidate.w - insetX; xx += 2) {
        if (gray[yy * w + xx] < darkCut) dark++;
      }
    }
    if (dark >= Math.max(12, typicalW * typicalH * .00035)) out.push(candidate);
  }
  return out;
}
function groupValues(values, tolerance) {
  const groups = [];
  for (const value of [...values].sort((a, b) => a - b)) {
    const last = groups[groups.length - 1];
    if (!last || Math.abs(value - median(last)) > tolerance) groups.push([value]);
    else last.push(value);
  }
  return groups.map(median);
}

function removeLongRules(mask, w, h) {
  const rows = new Uint32Array(h), cols = new Uint32Array(w);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) { rows[y]++; cols[x]++; }
  const rowCut = w * 0.46, colCut = h * 0.46;
  for (let y = 0; y < h; y++) if (rows[y] > rowCut) {
    for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) mask.fill(0, yy * w, (yy + 1) * w);
  }
  for (let x = 0; x < w; x++) if (cols[x] > colCut) {
    for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) for (let y = 0; y < h; y++) mask[y * w + xx] = 0;
  }
}

function clusterPieces(pieces, gap) {
  const parent = pieces.map((_, i) => i);
  const find = (i) => parent[i] === i ? i : (parent[i] = find(parent[i]));
  const join = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[b] = a; };
  for (let i = 0; i < pieces.length; i++) for (let j = i + 1; j < pieces.length; j++) {
    if (near(pieces[i], pieces[j], gap)) join(i, j);
  }
  const groups = new Map();
  pieces.forEach((piece, i) => {
    const root = find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(piece);
  });
  return [...groups.values()].map(unionBoxes);
}

function near(a, b, gap) {
  const xGap = Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w));
  const yGap = Math.max(0, Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h));
  if (xGap > gap || yGap > gap) return false;
  const combinedW = Math.max(a.x + a.w, b.x + b.w) - Math.min(a.x, b.x);
  const combinedH = Math.max(a.y + a.h, b.y + b.h) - Math.min(a.y, b.y);
  const base = Math.max(Math.max(a.w, a.h), Math.max(b.w, b.h), gap * 2);
  return combinedW < base * 3.8 && combinedH < base * 3.8;
}

function unionBoxes(list) {
  const x = Math.min(...list.map((b) => b.x)), y = Math.min(...list.map((b) => b.y));
  const right = Math.max(...list.map((b) => b.x + b.w)), bottom = Math.max(...list.map((b) => b.y + b.h));
  return { x, y, w: right - x, h: bottom - y, area: list.reduce((sum, b) => sum + b.area, 0) };
}
function padBox(box, w, h, pad) {
  const x = Math.max(0, box.x - pad), y = Math.max(0, box.y - pad);
  const right = Math.min(w, box.x + box.w + pad), bottom = Math.min(h, box.y + box.h + pad);
  return { x, y, w: right - x, h: bottom - y, area: box.area };
}
function removeDuplicates(boxes) {
  return boxes.filter((box, i) => !boxes.some((other, j) => j !== i && contains(other, box, .82) && other.w * other.h > box.w * box.h));
}
function contains(a, b, threshold) {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  return inter / Math.max(1, b.w * b.h) >= threshold;
}
function attachNearbyFragments(boxes, pieces, gap, w, h) {
  // Preserve already grouped characters; only absorb tiny detached dots close to one box.
  return boxes.map((box) => {
    const nearby = pieces.filter((p) => p.area < box.area * .09 && near(box, p, gap * .65));
    return nearby.length ? padBox(unionBoxes([box, ...nearby]), w, h, 2) : box;
  });
}
function groupAxis(items, coord, tolerance, vertical) {
  const sorted = [...items].sort((a, b) => coord(a) - coord(b));
  const groups = [];
  for (const item of sorted) {
    const last = groups[groups.length - 1];
    if (!last || Math.abs(coord(item) - median(last.map(coord))) > tolerance) groups.push([item]);
    else last.push(item);
  }
  void vertical;
  return groups;
}
function centerX(group) { return median(group.map((b) => b.x + b.w / 2)); }
function centerY(group) { return median(group.map((b) => b.y + b.h / 2)); }
function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}
function containRect(sw, sh, mw, mh) {
  const scale = Math.min(mw / sw, mh / sh);
  return { w: sw * scale, h: sh * scale };
}
