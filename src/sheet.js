// Geometry shared by the printable template, the preview, the warp target and
// the cell analysis. All positions derive from the four printed corner markers.

export const CANON = { w: 1200, h: 1480, margin: 40, gridW: 1120, gridH: 1400 };

// Print geometry in millimetres (A4 portrait).
export const PRINT = {
  pageW: 210,
  pageH: 297,
  gridLeft: 21,
  gridTop: 40,
  gridW: 168,
  gridH: 210,
  markMm: 7,
  markOffset: 6, // marker centre sits 6mm outside the grid corner
};

export function layoutFor(count) {
  if (!count || count < 1) return { cols: 1, rows: 1 };
  // Pick the column count whose cells land closest to square. Partial pages
  // (e.g. the last 40-char page) then use 6x7 instead of a tall 7x6 strip.
  let best = null;
  for (let cols = 3; cols <= 8; cols++) {
    const rows = Math.ceil(count / cols);
    const cw = PRINT.gridW / cols;
    const ch = PRINT.gridH / rows;
    const empty = cols * rows - count;
    const score = Math.abs(Math.log(cw / ch)) + empty * 0.015;
    if (!best || score < best.score) best = { cols, rows, score };
  }
  return { cols: best.cols, rows: best.rows };
}

/** Cell rectangle inside the canonical warped canvas (px). */
export function cellRect(count, i) {
  const { cols, rows } = layoutFor(count);
  const cw = CANON.gridW / cols, ch = CANON.gridH / rows;
  const c = i % cols, r = (i / cols) | 0;
  return {
    x: CANON.margin + c * cw,
    y: CANON.margin + r * ch,
    w: cw,
    h: ch,
  };
}

/** Marker centres in warp-canvas space. */
export const CANON_CORNERS = [
  { x: 0, y: 0 },
  { x: CANON.w, y: 0 },
  { x: CANON.w, y: CANON.h },
  { x: 0, y: CANON.h },
];

/** Cell rectangle in millimetres for print / preview. */
export function cellRectMm(count, i) {
  const { cols, rows } = layoutFor(count);
  const cw = PRINT.gridW / cols, ch = PRINT.gridH / rows;
  const c = i % cols, r = (i / cols) | 0;
  return {
    x: PRINT.gridLeft + c * cw,
    y: PRINT.gridTop + r * ch,
    w: cw,
    h: ch,
  };
}

export function markerRectsMm() {
  const s = PRINT.markMm;
  const o = PRINT.markOffset;
  const xs = [PRINT.gridLeft - o, PRINT.gridLeft + PRINT.gridW + o];
  const ys = [PRINT.gridTop - o, PRINT.gridTop + PRINT.gridH + o];
  const out = [];
  for (const y of ys) for (const x of xs) out.push({ x: x - s / 2, y: y - s / 2, s });
  return out;
}
