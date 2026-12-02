// Locate the four printed corner markers (black squares with a white centre).
// Falls back to any four square-ish dark blobs, then to null (manual adjust).

import { grayFromCanvas, boxBlur, connectedComponents, otsu, orderCorners, polygonArea, clamp } from './ops.js';

function holesOf(labels, w, h, compId, box) {
  // Flood the "not this component" pixels inside the bbox from its border.
  // Anything left unvisited is a hole.
  const bw = box.w, bh = box.h;
  if (bw < 6 || bh < 6) return 0;
  const visited = new Uint8Array(bw * bh);
  const stack = [];
  const passable = (x, y) => labels[(box.y + y) * w + (box.x + x)] !== compId;
  for (let x = 0; x < bw; x++) {
    if (passable(x, 0)) { visited[x] = 1; stack.push(x, 0); }
    if (passable(x, bh - 1)) { visited[(bh - 1) * bw + x] = 1; stack.push(x, bh - 1); }
  }
  for (let y = 0; y < bh; y++) {
    if (passable(0, y)) { visited[y * bw] = 1; stack.push(0, y); }
    if (passable(bw - 1, y)) { visited[y * bw + bw - 1] = 1; stack.push(bw - 1, y); }
  }
  while (stack.length) {
    const y = stack.pop(), x = stack.pop();
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue;
        const li = ny * bw + nx;
        if (visited[li] || !passable(nx, ny)) continue;
        visited[li] = 1;
        stack.push(nx, ny);
      }
    }
  }
  let hole = 0;
  for (let i = 0; i < bw * bh; i++) if (!visited[i] && passable(i % bw, (i / bw) | 0)) hole++;
  return hole;
}

function quadScore(pts, W, H) {
  const p = orderCorners(pts);
  const area = polygonArea(p);
  if (area < W * H * 0.12) return -1;
  // convexity — checked after spatial ordering, since the candidate list is
  // sorted by blob size, not by position
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = p[i], b = p[(i + 1) % 4], c = p[(i + 2) % 4];
    const cr = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cr) < 1e-6) return -1;
    const s = Math.sign(cr);
    if (!sign) sign = s; else if (s !== sign) return -1;
  }
  return area;
}

export function detectCorners(canvas) {
  const { g, w, h } = grayFromCanvas(canvas);
  const blur = boxBlur(g, w, h, 2);
  const t = clamp(Math.min(otsu(g) + 8, 120), 45, 140);
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) mask[i] = blur[i] < t ? 1 : 0;
  const { labels, stats, count } = connectedComponents(mask, w, h);

  const cand = [];
  const unit = Math.min(w, h);
  for (let id = 1; id <= count; id++) {
    const s = stats[id - 1];
    if (!s) continue;
    const ar = s.w / s.h;
    if (ar < 0.45 || ar > 2.2) continue;
    if (s.w < unit * 0.018 || s.w > unit * 0.2) continue;
    if (s.h < unit * 0.018 || s.h > unit * 0.2) continue;
    const fill = s.area / (s.w * s.h);
    if (fill < 0.4 || fill > 0.98) continue;
    const hole = holesOf(labels, w, h, id, s);
    const holeRatio = hole / s.area;
    cand.push({
      x: s.x + s.w / 2, y: s.y + s.h / 2,
      area: s.area, holeRatio, w: s.w, h: s.h,
      solid: fill > 0.85 && holeRatio < 0.05,
    });
  }

  const build = (list, needHole) => {
    const pool = list.filter((c) => (needHole ? c.holeRatio > 0.04 && c.holeRatio < 0.55 : c.solid));
    if (pool.length < 4) return null;
    // Keep the strongest candidates so combination search stays cheap.
    pool.sort((a, b) => b.area - a.area);
    const top = pool.slice(0, 14);
    let best = null, bestScore = -1;
    for (let a = 0; a < top.length - 3; a++)
      for (let b = a + 1; b < top.length - 2; b++)
        for (let c = b + 1; c < top.length - 1; c++)
          for (let d = c + 1; d < top.length; d++) {
            const q = orderCorners([top[a], top[b], top[c], top[d]]);
            const score = quadScore(q, w, h);
            if (score > bestScore) { bestScore = score; best = q; }
          }
    return best ? { pts: best, score: bestScore } : null;
  };

  let found = build(cand, true);
  if (!found) found = build(cand, false);
  if (!found) return { points: null, found: false };

  return { points: found.pts, found: true, area: found.score / (w * h) };
}
