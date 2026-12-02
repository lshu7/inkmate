import './style.css';
import {
  loadChars, allChars, glyphInkDataUrl, sheetTitle, scoreClass, fmtDate, pad4, rawUrl,
} from './data.js';
import { makeCanvas, fitCanvas, solveHomography, warpCanvas } from './cv/ops.js';
import { detectCorners } from './cv/detect.js';
import { analyzePage, analyzeCell, cropCell, loadGlyphImage } from './cv/evaluate.js';
import { CANON, CANON_CORNERS, PRINT, layoutFor, cellRect, cellRectMm, markerRectsMm } from './sheet.js';
import { savePage, listPages, getPage, clearPages, stripCell } from './store.js';

// ---------------------------------------------------------------- state
const state = {
  view: 'home',
  chars: [],
  sheet: { start: 0, count: 20 },
  workCanvas: null,
  photoUrl: null,
  corners: null,
  detected: false,
  drag: -1,
  result: null,
  sheetCanvas: null,      // 1200x1480 warped sheet currently shown
  currentPageId: null,
  history: [],
  detailIndex: -1,
  detailCell: null,
  refMode: 'raw',
  heatOn: false,
  printing: false,
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const SETTINGS_KEY = 'inkmate.settings.v1';
const SHEET_KEY = 'inkmate.sheet.v1';

function getSettings() {
  try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'); } catch { return {}; }
}
function setSettings(s) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
}
function loadSheetSetting() {
  try {
    const s = JSON.parse(localStorage.getItem(SHEET_KEY) || 'null');
    if (s && Number.isFinite(s.start) && Number.isFinite(s.count)) state.sheet = s;
  } catch { /* ignore */ }
}
function saveSheetSetting() {
  localStorage.setItem(SHEET_KEY, JSON.stringify(state.sheet));
}

// ---------------------------------------------------------------- views
function show(view) {
  state.view = view;
  $$('.view').forEach((v) => { v.hidden = v.dataset.view !== view; });
  $$('.tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.tab === view));
  const showTabs = ['home', 'history', 'settings'].includes(view);
  $('#tabbar').hidden = !showTabs;
  document.body.classList.toggle('no-tabs', !showTabs);
  window.scrollTo({ top: 0, behavior: 'auto' });
  syncSheetPill();
  if (view === 'capture') syncCaptureSub();
  if (view === 'history') renderHistory();
  if (view === 'settings') fillSettings();
}

$$('.tabbar button').forEach((b) => b.addEventListener('click', () => {
  if (b.dataset.tab === 'home') show('home');
  else if (b.dataset.tab === 'history') show('history');
  else show('settings');
}));
$('#brand-home').addEventListener('click', () => show('home'));
$('#btn-settings').addEventListener('click', () => show('settings'));
$$('[data-back]').forEach((b) => b.addEventListener('click', () => {
  if (b.dataset.back === 'result') show('result');
  else show('home');
}));

let toastTimer = 0;
function toast(msg, ms = 2200) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

// ---------------------------------------------------------------- sheet
function syncSheetPill() {
  const pill = $('#sheet-pill');
  if (state.view === 'home' || state.view === 'template') {
    pill.hidden = true;
    return;
  }
  pill.hidden = false;
  pill.textContent = `${state.sheet.count} 字 · 第 ${state.sheet.start + 1} 起`;
}

function syncCaptureSub() {
  const el = $('#capture-sub');
  if (!el) return;
  const total = allChars().length;
  const { start, count } = state.sheet;
  const actual = Math.max(0, Math.min(count, total - start));
  el.textContent = `正在批改：${sheetTitle(start, count)}（第 ${start + 1}–${start + actual} 字）。一次一页，四角定位标请完整入镜。`;
}

function startOptions(count) {
  const chars = allChars();
  const out = [];
  const step = count;
  for (let s = 0; s + 1 <= chars.length - 1; s += step) {
    const seg = chars.slice(s, s + Math.min(6, count)).map((c) => c.char).join('');
    const n = Math.floor(s / count) + 1;
    out.push({ value: s, label: `第 ${n} 张 · ${seg}…` });
  }
  return out;
}

function fillStartSelect() {
  const sel = $('#sheet-start');
  const count = state.sheet.count;
  const opts = startOptions(count);
  sel.innerHTML = '';
  for (const o of opts) {
    const el = document.createElement('option');
    el.value = o.value; el.textContent = o.label;
    if (o.value === state.sheet.start) el.selected = true;
    sel.appendChild(el);
  }
  if (![...sel.options].some((o) => Number(o.value) === state.sheet.start)) {
    // snap to the closest page boundary
    const snapped = Math.floor(state.sheet.start / count) * count;
    state.sheet.start = snapped;
    sel.value = String(snapped);
  }
  saveSheetSetting();
}

function renderHome() {
  const { start, count } = state.sheet;
  const chars = allChars();
  const seg = chars.slice(start, start + count);
  $('#home-sheet').hidden = !seg.length;
  if (!seg.length) return;
  $('#home-sheet-title').textContent = `${sheetTitle(start, count)}（${start + 1}–${start + seg.length}）`;
  const strip = $('#home-sheet-strip');
  strip.innerHTML = '';
  for (const c of seg.slice(0, 10)) {
    const s = document.createElement('span');
    s.textContent = c.char;
    strip.appendChild(s);
  }
  renderRecent();
}

async function renderRecent() {
  try {
    state.history = await listPages();
  } catch {
    state.history = [];
  }
  const recent = state.history.slice(0, 4);
  $('#recent-block').hidden = !recent.length;
  const list = $('#recent-list');
  list.innerHTML = '';
  for (const p of recent) list.appendChild(recentRow(p));
}

function recentRow(p) {
  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'recent-row';
  const score = p.total || 0;
  row.innerHTML = `
    <img src="${p.thumb}" alt="" />
    <span class="meta"><strong>${escapeHtml(p.title || '练习记录')}</strong><small>${fmtDate(p.date)}</small></span>
    <span class="score ${scoreClass(score)}">${score || '--'}</span>`;
  row.addEventListener('click', () => openHistoryPage(p.id));
  return row;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function renderSheetView() {
  fillStartSelect();
  renderPreview();
  renderCharPreview();
  renderSheetNote();
}

function renderSheetNote() {
  const { start, count } = state.sheet;
  const segLen = Math.max(0, Math.min(count, allChars().length - start));
  const lay = layoutFor(segLen);
  $('#sheet-preview-note').textContent =
    `${lay.cols} 列 × ${lay.rows} 行，本页 ${segLen} 字（上限 ${count}）。四角黑色方块是定位标，拍照时请完整入镜。`;
  void start;
}

async function renderPreview() {
  const host = $('#sheet-preview');
  await buildSheetDom(host, 'preview');
}

function renderCharPreview() {
  const host = $('#char-preview');
  host.innerHTML = '';
  const { start, count } = state.sheet;
  const seg = allChars().slice(start, start + count);
  for (const c of seg) {
    const s = document.createElement('span');
    s.textContent = c.char;
    s.title = c.pinyin || '';
    host.appendChild(s);
  }
}

function applyBox(el, x, y, w, h, mode) {
  if (mode === 'print') {
    el.style.left = `${x}mm`; el.style.top = `${y}mm`;
    el.style.width = `${w}mm`; el.style.height = `${h}mm`;
  } else {
    el.style.left = `${(x / PRINT.pageW) * 100}%`;
    el.style.top = `${(y / PRINT.pageH) * 100}%`;
    el.style.width = `${(w / PRINT.pageW) * 100}%`;
    el.style.height = `${(h / PRINT.pageH) * 100}%`;
  }
}

async function buildSheetDom(host, mode) {
  const { start, count } = state.sheet;
  const seg = allChars().slice(start, start + Math.min(count, allChars().length - start));
  host.innerHTML = '';
  host.classList.add(mode === 'print' ? 'print-sheet' : 'sheet-preview');

  const head = document.createElement('div');
  head.className = mode === 'print' ? 'ps-head' : 'pv-head';
  const pageNo = Math.floor(start / count) + 1;
  head.innerHTML = `<b>书法陪练 ·《曹全碑》</b><span>第 ${pageNo} 张 · 第 ${start + 1}–${start + seg.length} 字</span>`;
  host.appendChild(head);

  for (const m of markerRectsMm()) {
    const d = document.createElement('div');
    d.className = mode === 'print' ? 'ps-mark' : 'pv-mark';
    applyBox(d, m.x, m.y, m.s, m.s, mode);
    host.appendChild(d);
  }

  const cellCls = mode === 'print' ? 'ps-cell' : 'pv-cell';
  const cells = [];
  for (let i = 0; i < seg.length; i++) {
    const r = cellRectMm(seg.length, i);
    const d = document.createElement('div');
    d.className = cellCls;
    if (mode !== 'print') d.classList.add('is-loading');
    applyBox(d, r.x, r.y, r.w, r.h, mode);
    host.appendChild(d);
    cells.push({ d, i });
  }

  const foot = document.createElement('div');
  foot.className = mode === 'print' ? 'ps-foot' : 'pv-foot';
  foot.innerHTML = `<span>拍照时四角定位标需完整入镜</span><span>inkmate · 书法陪练</span>`;
  if (mode !== 'print') { foot.style.position = 'absolute'; foot.style.left = '10%'; foot.style.right = '10%'; foot.style.bottom = '2.5%'; }
  host.appendChild(foot);

  await Promise.all(cells.map(async ({ d, i }) => {
    try {
      const url = await glyphInkDataUrl(seg[i].i);
      const img = document.createElement('img');
      img.onload = () => d.classList.remove('is-loading');
      img.onerror = () => d.classList.remove('is-loading');
      img.src = url;
      img.alt = '';
      d.appendChild(img);
    } catch { /* a missing glyph should not block the sheet */ d.classList.remove('is-loading'); }
  }));
}

function printSheet() {
  const root = $('#print-root');
  root.innerHTML = '';
  buildSheetDom(root, 'print').then(() => {
    setTimeout(() => window.print(), 120);
  });
}

// ---------------------------------------------------------------- capture
function setFileMode(mode) {
  const input = $('#file-input');
  if (mode === 'camera') input.setAttribute('capture', 'environment');
  else input.removeAttribute('capture');
  input.value = '';
  input.click();
}

$('#btn-pick-camera').addEventListener('click', () => setFileMode('camera'));
$('#btn-pick-album').addEventListener('click', () => setFileMode('album'));
$('#file-input').addEventListener('change', (e) => {
  const f = e.target.files && e.target.files[0];
  if (f) handleFile(f);
});

async function handleFile(file) {
  try {
    const bitmap = await createImageBitmap(file).catch(() => loadImageFromFile(file));
    const canvas = fitCanvas(toCanvas(bitmap, bitmap.width, bitmap.height), 1800);
    state.workCanvas = canvas;
    state.photoUrl = canvas.toDataURL('image/jpeg', 0.9);
    $('#photo-img').src = state.photoUrl;
    $('#dropzone').hidden = true;
    $('#capture-stage').hidden = false;

    const wrap = $('#photo-wrap');
    wrap.style.aspectRatio = `${canvas.width} / ${canvas.height}`;
    wrap.style.width = `min(100%, calc(62vh * ${(canvas.width / canvas.height).toFixed(4)}))`;

    const det = detectCorners(canvas);
    if (det.found) {
      state.corners = det.points;
      state.detected = true;
    } else {
      state.corners = insetCorners(canvas.width, canvas.height);
      state.detected = false;
    }
    drawCorners();
    setDetectStatus();
  } catch (err) {
    console.error(err);
    toast('这张图片读不出来，换一张试试');
  }
}

function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image decode failed')); };
    img.src = url;
  });
}

function toCanvas(img, w, h) {
  const c = makeCanvas(w, h);
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);
  return c;
}

function insetCorners(w, h) {
  const x = w * 0.1, y = h * 0.1;
  return [{ x, y }, { x: w - x, y }, { x: w - x, y: h - y }, { x, y: h - y }];
}

function drawCorners() {
  const svg = $('#corner-layer');
  const { workCanvas, corners } = state;
  if (!workCanvas || !corners) return;
  const w = workCanvas.width, h = workCanvas.height;
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  const pts = corners.map((p) => `${p.x},${p.y}`).join(' ');
  const r = Math.max(10, Math.min(w, h) * 0.018);
  svg.innerHTML = `
    <polygon class="quad" points="${pts}"></polygon>
    ${corners.map((p, i) => `<circle class="handle" data-i="${i}" cx="${p.x}" cy="${p.y}" r="${r}"></circle>`).join('')}`;
  svg.querySelectorAll('.handle').forEach((el) => {
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      state.drag = Number(el.dataset.i);
      svg.setPointerCapture(e.pointerId);
    });
  });
}

function setDetectStatus() {
  const el = $('#detect-status');
  if (state.detected) {
    el.className = 'detect-status ok';
    el.textContent = '已找到纸面四角。如果位置不准，拖动四个角点对准黑色定位标。';
  } else {
    el.className = 'detect-status warn';
    el.textContent = '没自动找到四角，请拖动四个角点，对准纸上的黑色方块。';
  }
}

const cornerLayer = $('#corner-layer');
cornerLayer.addEventListener('pointermove', (e) => {
  if (state.drag < 0 || !state.workCanvas) return;
  const rect = cornerLayer.getBoundingClientRect();
  const x = ((e.clientX - rect.left) / rect.width) * state.workCanvas.width;
  const y = ((e.clientY - rect.top) / rect.height) * state.workCanvas.height;
  state.corners[state.drag] = { x, y };
  drawCorners();
  // drawCorners replaced the handles; keep capturing on the svg
  cornerLayer.setPointerCapture(e.pointerId);
});
const endDrag = (e) => {
  if (state.drag >= 0) {
    state.drag = -1;
    try { cornerLayer.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    setDetectStatus();
  }
};
cornerLayer.addEventListener('pointerup', endDrag);
cornerLayer.addEventListener('pointercancel', endDrag);

$('#btn-repick').addEventListener('click', () => {
  $('#dropzone').hidden = false;
  $('#capture-stage').hidden = true;
});

$('#btn-analyze').addEventListener('click', runAnalysis);

async function runAnalysis() {
  if (!state.workCanvas || !state.corners) return;
  show('analyzing');
  stepProgress(0.04, '正在校正纸面', '找到四角 · 拉正纸面 · 切分字格');
  await tick(60);

  const H = solveHomography(CANON_CORNERS, state.corners);
  if (!H) {
    toast('四角位置不合理，请重新对准');
    show('capture');
    return;
  }
  const warp = warpCanvas(state.workCanvas, H, CANON.w, CANON.h);
  stepProgress(0.3, '正在切分字格', '提取墨迹 · 对齐原碑字形');
  await tick(30);

  let result;
  try {
    result = await analyzePage(warp, state.sheet, allChars(), (p) => {
      stepProgress(0.3 + p * 0.66, '正在逐字比对', `${Math.round(p * 100)}% · 结体 / 笔画 / 布白`);
    });
  } catch (err) {
    console.error(err);
    toast('分析出错，换一张照片试试');
    show('capture');
    return;
  }
  result.start = state.sheet.start;
  result.count = result.cells.length;
  result.title = sheetTitle(state.sheet.start, state.sheet.count);
  result.date = Date.now();

  state.result = result;
  state.sheetCanvas = warp;
  state.currentPageId = Date.now();
  stepProgress(1, '完成', '正在整理批注');
  await tick(120);

  renderResult();
  show('result');
  saveCurrentPage();
}

function stepProgress(v, title, sub) {
  const bar = $('#analyze-bar');
  bar.style.width = `${Math.round(v * 100)}%`;
  if (title) $('#analyze-title').textContent = title;
  if (sub) $('#analyze-sub').textContent = sub;
}

const tick = (ms) => new Promise((r) => setTimeout(r, ms));

function makeThumb(canvas) {
  const c = makeCanvas(180, 222);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, 180, 222);
  ctx.drawImage(canvas, 0, 0, 180, 222);
  return c.toDataURL('image/jpeg', 0.72);
}

async function saveCurrentPage() {
  const r = state.result;
  if (!r) return;
  try {
    const sheetUrl = state.sheetCanvas.toDataURL('image/jpeg', 0.82);
    await savePage({
      id: state.currentPageId,
      date: r.date,
      start: r.start,
      count: r.count,
      title: r.title,
      total: r.total,
      good: r.good,
      mid: r.mid,
      bad: r.bad,
      thumb: makeThumb(state.sheetCanvas),
      sheet: sheetUrl,
      cells: r.cells.map(stripCell),
    });
    renderRecent();
  } catch (e) {
    console.error('save failed', e);
  }
}

// ---------------------------------------------------------------- result
function renderResult() {
  const r = state.result;
  if (!r) return;
  const title = r.title || '练习记录';
  $('#result-title').textContent = `${title} ·《曹全碑》批注`;
  const subParts = [`共 ${r.cells.length} 字`];
  if (r.good) subParts.push(`${r.good} 字值得保留`);
  if (r.bad) subParts.push(`${r.bad} 字重点修改`);
  if (r.empty) subParts.push(`${r.empty} 格未写`);
  $('#result-sub').textContent = subParts.join(' · ');

  const sc = $('#result-score');
  sc.className = `result-score ${scoreClass(r.total)}`;
  sc.innerHTML = `<b>${r.scored ? r.total : '--'}</b><span>总评</span>`;

  const canvas = $('#result-canvas');
  canvas.width = state.sheetCanvas.width;
  canvas.height = state.sheetCanvas.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(state.sheetCanvas, 0, 0);

  drawResultOverlay();
  renderNotes();
}

function drawResultOverlay() {
  const r = state.result;
  const host = $('#result-overlay');
  const W = CANON.w, H = CANON.h;
  const noted = r.noted || [];
  const numbers = new Map();
  noted.forEach((c, k) => numbers.set(c.i, k + 1));

  let svg = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">`;
  for (const c of r.cells) {
    const rc = c.rect;
    if (c.empty) {
      svg += `<g class="cell-hit" data-cell="${c.i}"><rect x="${rc.x}" y="${rc.y}" width="${rc.w}" height="${rc.h}" fill="transparent"/></g>`;
      continue;
    }
    if (c.score >= 80) {
      svg += `<rect class="frame-good" x="${rc.x + 3}" y="${rc.y + 3}" width="${rc.w - 6}" height="${rc.h - 6}" rx="3"/>`;
    } else if (c.score >= 65) {
      svg += `<rect class="frame-mid" x="${rc.x + 3}" y="${rc.y + 3}" width="${rc.w - 6}" height="${rc.h - 6}" rx="3"/>`;
    } else {
      const reg = c.region || { x: 0.5, y: 0.5 };
      const cx = rc.x + reg.x * rc.w, cy = rc.y + reg.y * rc.h;
      const rad = Math.min(rc.w, rc.h) * 0.36;
      svg += `<circle class="circle-low" cx="${cx}" cy="${cy}" r="${rad}" data-ring="${c.i}"/>`;
    }
    svg += `<g class="cell-hit" data-cell="${c.i}">`;
    svg += `<rect x="${rc.x}" y="${rc.y}" width="${rc.w}" height="${rc.h}" fill="transparent"/>`;
    const n = numbers.get(c.i);
    if (n) {
      const bx = rc.x + rc.w - 24, by = rc.y + 3;
      svg += `<rect class="num-bg" x="${bx}" y="${by}" width="21" height="21" rx="10.5"/>`;
      svg += `<text class="num" x="${bx + 10.5}" y="${by + 15}" text-anchor="middle">${n}</text>`;
    }
    svg += '</g>';
  }
  svg += '</svg>';
  host.innerHTML = svg;
  host.querySelectorAll('.cell-hit').forEach((g) => {
    g.addEventListener('click', () => openDetail(Number(g.dataset.cell)));
  });
}

function renderNotes() {
  const r = state.result;
  const notes = r.noted || [];
  const list = $('#notes');
  list.innerHTML = '';
  $('#notes-count').textContent = notes.length ? `最需要改的 ${notes.length} 字` : '';
  $('#result-empty').hidden = notes.length > 0 || r.scored > 0;

  notes.forEach((c, k) => {
    const li = document.createElement('li');
    const first = c.issues && c.issues[0];
    const txt = first ? first.text : '整体还行，再稳一点';
    li.innerHTML = `
      <button type="button">
        <span class="no">${k + 1}</span>
        <span class="txt"><b>${escapeHtml(c.meta.char)}</b>${escapeHtml(txt)}</span>
        <span class="sc ${scoreClass(c.score)}">${c.score}</span>
      </button>`;
    li.querySelector('button').addEventListener('click', () => {
      openDetail(c.i);
      const ring = $(`[data-ring="${c.i}"]`);
      if (ring) { ring.classList.add('pulse'); setTimeout(() => ring.classList.remove('pulse'), 2400); }
    });
    list.appendChild(li);
  });
}

// ---------------------------------------------------------------- detail
async function openDetail(index) {
  const r = state.result;
  if (!r) return;
  const cell = r.cells[index];
  if (!cell) return;
  state.detailIndex = index;
  state.detailCell = cell;

  $('#detail-char').textContent = cell.meta.char;
  $('#detail-meta').textContent = `${cell.meta.pinyin || ''} · 原碑第 ${cell.meta.i + 1} 字`;
  $('#detail-verdict').textContent = cell.empty ? '这一格还没写' : (cell.verdict || '');
  const sc = $('#detail-score');
  sc.className = `result-score ${scoreClass(cell.score)}`;
  sc.innerHTML = `<b>${cell.score == null ? '--' : cell.score}</b><span>单字</span>`;

  const subs = cell.subs || { structure: 0, strokes: 0, whitespace: 0 };
  const rows = $$('#detail-bars .bar');
  const vals = [subs.structure, subs.strokes, subs.whitespace];
  rows.forEach((row, k) => {
    const b = row.querySelector('b');
    const v = vals[k] || 0;
    b.style.width = `${v}%`;
    b.className = scoreClass(v);
    row.querySelector('em').textContent = v || '--';
  });

  // notes
  const host = $('#detail-notes');
  host.innerHTML = '';
  if (cell.empty) {
    const d = document.createElement('div');
    d.className = 'detail-note';
    d.innerHTML = '<b>这一格还是空的。</b>写完再传一次，或者直接在格子里补写这一字。';
    host.appendChild(d);
  } else {
    for (const iss of (cell.issues || [])) {
      const d = document.createElement('div');
      d.className = 'detail-note';
      d.innerHTML = `<b>${escapeHtml(iss.short)}。</b>${escapeHtml(iss.text)}`;
      host.appendChild(d);
    }
    if (cell.positive) {
      const d = document.createElement('div');
      d.className = 'detail-note good';
      d.innerHTML = `<b>值得保留：</b>${escapeHtml(cell.positive)}`;
      host.appendChild(d);
    }
    if (!cell.issues || !cell.issues.length) {
      const d = document.createElement('div');
      d.className = 'detail-note good';
      d.innerHTML = `<b>这一遍很稳。</b>字形与原碑贴合，保持这个松紧。`;
      host.appendChild(d);
    }
    const tip = document.createElement('div');
    tip.className = 'detail-note';
    tip.style.borderLeftColor = 'var(--muted)';
    const ar = cell.metrics ? cell.metrics.aspectRef : 1;
    const shape = ar > 1.12 ? '原碑此字取扁势，横向舒展，竖向收紧' : ar < 0.9 ? '原碑此字偏长，纵向要立住' : '原碑此字近方，四周留白要匀';
    tip.innerHTML = `<b>原碑看点。</b>${shape}。对照右边拓本看主笔的走向。`;
    host.appendChild(tip);
  }

  state.refMode = 'raw';
  state.heatOn = false;
  $('#detail-heat-box').hidden = true;
  $('#heat-legend').hidden = true;
  $('#btn-detail-ref').textContent = '看字形';
  $('#btn-detail-heat').textContent = '叠合偏差';

  await renderDetailVisuals(cell);
  show('detail');
}

async function renderDetailVisuals(cell) {
  // Re-run the cell analysis so the masks are available even for history pages.
  const sheet = state.sheetCanvas;
  if (!sheet || !cell.rect) return;
  const cellCanvas = cropCell(sheet, cell.rect, 420);
  let fresh = null;
  try {
    const img = await loadGlyphImage(cell.meta.i);
    fresh = await analyzeCell(cellCanvas, img, cell.meta);
  } catch { /* ignore */ }

  drawUser(cellCanvas);
  await drawRef(cell);
  drawHeat(fresh || cell);
}

function drawUser(cellCanvas) {
  const c = $('#detail-user');
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fffdf7';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(cellCanvas, 0, 0, c.width, c.height);
}

async function drawRef(cell) {
  const c = $('#detail-ref');
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fffdf7';
  ctx.fillRect(0, 0, c.width, c.height);
  if (state.refMode === 'mask') {
    try {
      const img = await loadGlyphImage(cell.meta.i);
      const tmp = makeCanvas(256, 256);
      const tctx = tmp.getContext('2d');
      tctx.drawImage(img, 0, 0);
      const d = tctx.getImageData(0, 0, 256, 256);
      const out = tctx.createImageData(256, 256);
      for (let i = 0, j = 0; i < d.data.length; i += 4, j += 4) {
        const a = d.data[i] / 255;
        out.data[j] = 28; out.data[j + 1] = 22; out.data[j + 2] = 18;
        out.data[j + 3] = Math.round(a * 255);
      }
      tctx.putImageData(out, 0, 0);
      ctx.drawImage(tmp, 0, 0, c.width, c.height);
    } catch { /* ignore */ }
  } else {
    try {
      const img = await loadImage(rawUrl(cell.meta.i));
      const s = Math.min(c.width / img.width, c.height / img.height);
      const w = img.width * s, h = img.height * s;
      ctx.drawImage(img, (c.width - w) / 2, (c.height - h) / 2, w, h);
    } catch { /* ignore */ }
  }
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}

function drawHeat(cell) {
  const c = $('#detail-heat');
  if (!cell || !cell.ink || !cell.ref) {
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fffdf7';
    ctx.fillRect(0, 0, c.width, c.height);
    return;
  }
  const S = cell.S || 200;
  const ink = cell.ink, ref = cell.ref;
  // distance maps for tolerance
  const du = distMap(ink, S);
  const dr = distMap(ref, S);
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(c.width, c.height);
  const d = img.data;
  const scale = c.width / S;
  for (let y = 0; y < c.height; y++) {
    const sy = (y / scale) | 0;
    for (let x = 0; x < c.width; x++) {
      const sx = (x / scale) | 0;
      const i = sy * S + sx;
      let r = 250, g = 246, b = 236;
      if (ink[i] && dr[i] > 5) { r = 163; g = 58; b = 44; }          // extra ink
      else if (ref[i] && du[i] > 4) { r = 63; g = 95; b = 138; }    // missing
      else if (ink[i]) { r = 32; g = 26; b = 21; }                  // good ink
      else if (ref[i]) { r = 79; g = 125; b = 104; }                // matched ref area
      const j = (y * c.width + x) * 4;
      d[j] = r; d[j + 1] = g; d[j + 2] = b; d[j + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}

function distMap(mask, S) {
  // simple two-pass chamfer, same as ops.distanceTransform but local to avoid a
  // circular import in the detail path
  const INF = 1e9;
  const d = new Float32Array(S * S);
  for (let i = 0; i < S * S; i++) d[i] = mask[i] ? 0 : INF;
  const a = 1, b = 1.4142;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const i = y * S + x;
    let v = d[i];
    if (x > 0) v = Math.min(v, d[i - 1] + a);
    if (y > 0) {
      v = Math.min(v, d[i - S] + a);
      if (x > 0) v = Math.min(v, d[i - S - 1] + b);
      if (x < S - 1) v = Math.min(v, d[i - S + 1] + b);
    }
    d[i] = v;
  }
  for (let y = S - 1; y >= 0; y--) for (let x = S - 1; x >= 0; x--) {
    const i = y * S + x;
    let v = d[i];
    if (x < S - 1) v = Math.min(v, d[i + 1] + a);
    if (y < S - 1) {
      v = Math.min(v, d[i + S] + a);
      if (x < S - 1) v = Math.min(v, d[i + S + 1] + b);
      if (x > 0) v = Math.min(v, d[i + S - 1] + b);
    }
    d[i] = v;
  }
  return d;
}

$('#btn-detail-ref').addEventListener('click', async () => {
  state.refMode = state.refMode === 'raw' ? 'mask' : 'raw';
  $('#btn-detail-ref').textContent = state.refMode === 'mask' ? '看原碑' : '看字形';
  if (state.detailCell) await drawRef(state.detailCell);
});

$('#btn-detail-heat').addEventListener('click', () => {
  state.heatOn = !state.heatOn;
  $('#detail-heat-box').hidden = !state.heatOn;
  $('#heat-legend').hidden = !state.heatOn;
  $('#btn-detail-heat').textContent = state.heatOn ? '收起偏差' : '叠合偏差';
});

$('#btn-detail-flag').addEventListener('click', () => {
  const cell = state.detailCell;
  if (!cell) return;
  const rec = {
    ts: Date.now(),
    pageId: state.currentPageId || null,
    at: state.detailIndex,
    char: cell.meta?.char || '',
    score: cell.score,
    subs: cell.subs || null,
  };
  try {
    const arr = JSON.parse(localStorage.getItem('inkmate_flags') || '[]');
    arr.push(rec);
    localStorage.setItem('inkmate_flags', JSON.stringify(arr.slice(-300)));
    toast('已记为待校准样本，只存在本机');
  } catch {
    toast('本机存储不可用，这条没记下');
  }
});

$('#btn-detail-ai').addEventListener('click', () => requestAi());
$('#ai-close').addEventListener('click', () => { $('#ai-box').hidden = true; });

// ---------------------------------------------------------------- AI
async function requestAi() {
  const cell = state.detailCell;
  if (!cell) return;
  const s = getSettings();
  if (!s.key) {
    toast('先到设置里填火山方舟 API Key');
    show('settings');
    return;
  }
  const box = $('#ai-box');
  const body = $('#ai-body');
  box.hidden = false;
  body.innerHTML = '<span class="loading">豆包正在看字……</span>';

  try {
    const userCanvas = cropCell(state.sheetCanvas, cell.rect, 320);
    const userUrl = userCanvas.toDataURL('image/jpeg', 0.82);
    let refUrl = null;
    try {
      const blob = await (await fetch(rawUrl(cell.meta.i))).blob();
      refUrl = await new Promise((res) => {
        const fr = new FileReader();
        fr.onload = () => res(fr.result);
        fr.readAsDataURL(blob);
      });
    } catch { /* optional */ }

    const issues = (cell.issues || []).map((x) => x.text).join('；') || '无明显问题';
    const prompt = [
      `你是隶书《曹全碑》的老师。第一张是学生写的「${cell.meta.char}」，第二张是原碑拓本。`,
      `本地规则评分：单字 ${cell.score} 分，结体 ${cell.subs?.structure}，笔画 ${cell.subs?.strokes}，布白 ${cell.subs?.whitespace}。`,
      `主要问题：${issues}。`,
      '请用 3 句话点评，总共不超过 120 字：先肯定一个优点；再指出最值得改的一处并说清怎么改；最后给一个可执行的小练习。不要用玄学词。',
    ].join('');
    const content = [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: userUrl } }];
    if (refUrl) content.push({ type: 'image_url', image_url: { url: refUrl } });

    const res = await fetch(s.url || 'https://ark.cn-beijing.volces.com/api/v3/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.key}` },
      body: JSON.stringify({
        model: s.model || 'doubao-1.5-vision-pro-32k',
        messages: [{ role: 'user', content }],
        temperature: 0.4,
        max_tokens: 500,
      }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const text = json.choices?.[0]?.message?.content || '没有拿到点评内容。';
    body.textContent = text;
  } catch (e) {
    console.error(e);
    body.innerHTML = `<span class="loading">点评失败：${escapeHtml(e.message)}。请检查 Key、模型和网络。</span>`;
  }
}

// ---------------------------------------------------------------- history
async function renderHistory() {
  const list = $('#history-list');
  try {
    state.history = await listPages();
  } catch { state.history = []; }
  list.innerHTML = '';
  $('#history-empty').hidden = state.history.length > 0;
  for (const p of state.history) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'history-card';
    card.innerHTML = `
      <img src="${p.thumb}" alt="" />
      <span class="meta"><strong>${escapeHtml(p.title || '练习记录')}</strong>
      <small>${fmtDate(p.date)}</small><em>${p.count} 字 · 第 ${(p.start || 0) + 1} 起</em></span>
      <span class="score ${scoreClass(p.total)}">${p.total || '--'}</span>`;
    card.addEventListener('click', () => openHistoryPage(p.id));
    list.appendChild(card);
  }
}

async function openHistoryPage(id) {
  const rec = await getPage(id);
  if (!rec) { toast('这条记录找不到了'); return; }
  const img = await loadImage(rec.sheet);
  const canvas = makeCanvas(CANON.w, CANON.h);
  canvas.getContext('2d').drawImage(img, 0, 0, CANON.w, CANON.h);
  state.result = {
    cells: rec.cells,
    start: rec.start,
    count: rec.count,
    title: rec.title,
    total: rec.total,
    good: rec.good,
    mid: rec.mid,
    bad: rec.bad,
    scored: rec.cells.filter((c) => !c.empty && c.score != null).length,
    empty: rec.cells.filter((c) => c.empty).length,
    date: rec.date,
    noted: rec.cells.filter((c) => !c.empty && c.score != null && c.score < 80).sort((a, b) => a.score - b.score).slice(0, 6),
  };
  state.sheetCanvas = canvas;
  state.currentPageId = rec.id;
  renderResult();
  show('result');
}

// ---------------------------------------------------------------- settings
function fillSettings() {
  const s = getSettings();
  $('#set-ark-key').value = s.key || '';
  $('#set-ark-model').value = s.model || '';
  $('#set-ark-url').value = s.url || 'https://ark.cn-beijing.volces.com/api/v3/chat/completions';
}

$('#btn-save-settings').addEventListener('click', () => {
  const s = {
    key: $('#set-ark-key').value.trim(),
    model: $('#set-ark-model').value.trim(),
    url: $('#set-ark-url').value.trim(),
  };
  setSettings(s);
  toast(s.key ? '已保存，单字详情里可以试 AI 点评' : '已保存（未填 Key，AI 点评不可用）');
});

$('#btn-clear-data').addEventListener('click', async () => {
  if (!confirm('确定清空本机全部练习记录？')) return;
  await clearPages();
  try { localStorage.removeItem('inkmate_flags'); } catch { /* ignore */ }
  state.history = [];
  renderRecent();
  renderHistory();
  toast('已清空');
});

// ---------------------------------------------------------------- wiring
$('#btn-upload-home').addEventListener('click', () => {
  show('capture');
  setTimeout(() => setFileMode('album'), 0);
});
$('#btn-template-home').addEventListener('click', () => {
  show('template');
  renderSheetView();
});
$('#btn-change-sheet').addEventListener('click', () => {
  show('template');
  renderSheetView();
});
$('#btn-all-history').addEventListener('click', () => show('history'));
$('#btn-result-home').addEventListener('click', () => show('home'));
$('#btn-result-new').addEventListener('click', () => {
  $('#dropzone').hidden = false;
  $('#capture-stage').hidden = true;
  show('capture');
});
$('#btn-print').addEventListener('click', printSheet);
$('#btn-use-sheet').addEventListener('click', () => {
  show('capture');
  setTimeout(() => setFileMode('album'), 0);
});

$('#sheet-count').addEventListener('change', (e) => {
  const count = Number(e.target.value);
  state.sheet.count = count;
  // keep the same page number if possible
  const page = Math.floor(state.sheet.start / 20);
  state.sheet.start = Math.max(0, Math.min(page * count, allChars().length - count));
  saveSheetSetting();
  renderSheetView();
});
$('#sheet-start').addEventListener('change', (e) => {
  state.sheet.start = Number(e.target.value);
  saveSheetSetting();
  renderPreview();
  renderCharPreview();
  renderSheetNote();
});

// ---------------------------------------------------------------- boot
async function boot() {
  loadSheetSetting();
  try {
    state.chars = await loadChars();
  } catch (e) {
    console.error(e);
    toast('字库加载失败，请刷新页面');
    return;
  }
  if (!state.chars.length) return;
  if (state.sheet.count > 50) state.sheet.count = 50;
  if (state.sheet.start + state.sheet.count > state.chars.length) {
    state.sheet.start = Math.max(0, state.chars.length - state.sheet.count);
  }
  state.sheet.start = Math.floor(state.sheet.start / state.sheet.count) * state.sheet.count;
  renderHome();
  fillStartSelect();
  show('home');

  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {});
  }
}

boot();
