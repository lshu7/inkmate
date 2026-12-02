import './style.css';
import { loadChars, allChars, firstIndexOfChar, scoreClass, fmtDate, rawUrl } from './data.js';
import { makeCanvas, fitCanvas } from './cv/ops.js';
import { analyzeCell, cropCell, loadGlyphImage } from './cv/evaluate.js';
import { savePage, listPages, getPage, clearPages, stripCell } from './store.js';
import { getAiSettings, saveAiSettings, hasAiService, recognizePage, evaluateBatch } from './ai.js';
import { detectCharacterBoxes, orderBoxes, composeReviewSheet, reviewPrompt } from './free.js';

const state = {
  view: 'home',
  chars: [],
  workCanvas: null,
  photoUrl: null,
  result: null,
  pageCanvas: null,
  currentPageId: null,
  history: [],
  detailIndex: -1,
  detailCell: null,
  detailAnalysis: null,
  runId: 0,
  styleReferences: null,
  flowMode: 'free',
  freeBoxes: [],
  freeOriginalBoxes: [],
  addingBox: false,
  drawStart: null,
  shareCanvas: null,
  shareFile: null,
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const refDataCache = new Map();

function show(view) {
  state.view = view;
  $$('.view').forEach((el) => { el.hidden = el.dataset.view !== view; });
  $$('.tabbar button').forEach((el) => el.classList.toggle('active', el.dataset.tab === view));
  const tabs = ['home', 'history', 'settings'].includes(view);
  $('#tabbar').hidden = !tabs;
  document.body.classList.toggle('no-tabs', !tabs);
  window.scrollTo({ top: 0, behavior: 'auto' });
  if (view === 'history') renderHistory();
  if (view === 'settings') fillSettings();
}

$$('.tabbar button').forEach((button) => button.addEventListener('click', () => show(button.dataset.tab)));
$('#brand-home').addEventListener('click', () => show('home'));
$('#btn-settings').addEventListener('click', () => show('settings'));
$$('[data-back]').forEach((button) => button.addEventListener('click', () => show(button.dataset.back)));

let toastTimer = 0;
function toast(message, ms = 2600) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------------------------------------------------------------- home / history summaries
async function renderRecent() {
  try { state.history = await listPages(); } catch { state.history = []; }
  const recent = state.history.slice(0, 4);
  $('#recent-block').hidden = !recent.length;
  const list = $('#recent-list');
  list.innerHTML = '';
  recent.forEach((page) => list.appendChild(historyRow(page, 'recent-row')));
}
function historyRow(page, className) {
  const row = document.createElement('button');
  row.type = 'button';
  row.className = className;
  const score = page.total || 0;
  row.innerHTML = `<img src="${page.thumb}" alt="" /><span class="meta"><strong>${escapeHtml(page.title || 'AI 练字点评')}</strong><small>${fmtDate(page.date)}</small>${className === 'history-card' ? `<em>${page.count || 0} 字 · AI 识别</em>` : ''}</span><span class="score ${scoreClass(score)}">${score || '--'}</span>`;
  row.addEventListener('click', () => openHistoryPage(page.id));
  return row;
}

// ---------------------------------------------------------------- upload
function setFileMode(mode) {
  const input = $('#file-input');
  if (mode === 'camera') input.setAttribute('capture', 'environment');
  else input.removeAttribute('capture');
  input.value = '';
  input.click();
}
$('#btn-pick-camera').addEventListener('click', () => setFileMode('camera'));
$('#btn-pick-album').addEventListener('click', () => setFileMode('album'));
$('#file-input').addEventListener('change', (event) => {
  const file = event.target.files?.[0];
  if (file) handleFile(file);
});

async function handleFile(file) {
  if (!file.type.startsWith('image/')) { toast('请选择一张图片'); return; }
  if (file.size > 25 * 1024 * 1024) { toast('图片超过 25MB，请先压缩'); return; }
  try {
    const bitmap = await createImageBitmap(file).catch(() => loadImageFromFile(file));
    const original = toCanvas(bitmap, bitmap.width, bitmap.height);
    const canvas = fitCanvas(original, 1800);
    state.workCanvas = canvas;
    state.pageCanvas = canvas;
    state.photoUrl = canvas.toDataURL('image/jpeg', 0.88);
    $('#photo-img').src = state.photoUrl;
    $('#dropzone').hidden = true;
    $('#capture-stage').hidden = false;
    $('#ai-consent').checked = false;
    const wrap = $('#photo-wrap');
    wrap.style.aspectRatio = `${canvas.width} / ${canvas.height}`;
    wrap.style.width = `min(100%, calc(62vh * ${(canvas.width / canvas.height).toFixed(4)}))`;
  } catch (error) {
    console.error(error);
    toast('这张图片读不出来，请换 JPG 或 PNG 再试');
  }
}
function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image decode failed')); };
    image.src = url;
  });
}
function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = url;
  });
}
function toCanvas(image, width, height) {
  const canvas = makeCanvas(width, height);
  canvas.getContext('2d').drawImage(image, 0, 0, width, height);
  return canvas;
}

$('#btn-repick').addEventListener('click', () => {
  $('#dropzone').hidden = false;
  $('#capture-stage').hidden = true;
  state.workCanvas = null;
});
$('#btn-analyze').addEventListener('click', runAnalysis);
$('#btn-cancel-analysis').addEventListener('click', () => {
  state.runId++;
  show('capture');
  toast('已取消');
});

// ---------------------------------------------------------------- free local preparation + share to Doubao
$('#btn-free-prepare').addEventListener('click', prepareFreeReview);
$('#btn-redetect').addEventListener('click', prepareFreeReview);
$('#btn-add-box').addEventListener('click', () => setAddBoxMode(!state.addingBox));
$('#btn-free-back').addEventListener('click', () => {
  $('#dropzone').hidden = false;
  $('#capture-stage').hidden = true;
  show('capture');
});
$('#free-order').addEventListener('change', renderBoxEditor);
$('#btn-compose-review').addEventListener('click', composeFreeReview);
$('#btn-copy-prompt').addEventListener('click', async () => {
  const ok = await copyText($('#share-prompt').value);
  toast(ok ? '提示词已复制' : '复制失败，请长按提示词手动复制');
});
$('#btn-share-doubao').addEventListener('click', shareReviewImage);
$('#btn-save-review').addEventListener('click', saveReviewImage);

async function prepareFreeReview() {
  if (!state.workCanvas) return;
  show('analyzing');
  progress(.12, '正在本地整理照片', '检测格线和墨迹 · 不会上传图片');
  await tick(50);
  try {
    const boxes = await detectCharacterBoxes(state.workCanvas);
    state.freeBoxes = boxes.map((box, index) => ({ ...box, id: `b${Date.now()}-${index}` }));
    state.freeOriginalBoxes = state.freeBoxes.map((box) => ({ ...box }));
    state.addingBox = false;
    state.drawStart = null;
    progress(1, `找到 ${boxes.length} 个候选字框`, '请确认误框和漏字');
    await tick(100);
    renderBoxEditor();
    show('free-confirm');
    if (!boxes.length) {
      setAddBoxMode(true);
      toast('没有自动找到字，请在每个字上拖框补上');
    } else if (boxes.length > 50) {
      toast('候选框超过 50 个，请点掉误框后再继续', 4200);
    }
  } catch (error) {
    console.error(error);
    state.freeBoxes = [];
    renderBoxEditor();
    show('free-confirm');
    setAddBoxMode(true);
    toast('自动检测失败，请手动框出要点评的字');
  }
}

function renderBoxEditor() {
  if (!state.workCanvas) return;
  const canvas = $('#box-canvas');
  canvas.width = state.workCanvas.width;
  canvas.height = state.workCanvas.height;
  canvas.getContext('2d').drawImage(state.workCanvas, 0, 0);
  const overlay = $('#box-overlay');
  overlay.setAttribute('viewBox', `0 0 ${canvas.width} ${canvas.height}`);
  const ordered = orderBoxes(state.freeBoxes, $('#free-order').value);
  const numbers = new Map(ordered.map((box, index) => [box.id, index + 1]));
  overlay.innerHTML = state.freeBoxes.map((box) => `
    <g class="edit-box" data-id="${box.id}">
      <rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="4"/>
      <circle cx="${box.x + 18}" cy="${box.y + 18}" r="17"/>
      <text x="${box.x + 18}" y="${box.y + 24}" text-anchor="middle">${numbers.get(box.id)}</text>
    </g>`).join('');
  $('#free-box-count').textContent = String(state.freeBoxes.length);
  $('#btn-compose-review').disabled = !state.freeBoxes.length || state.freeBoxes.length > 50;
  overlay.querySelectorAll('.edit-box').forEach((group) => group.addEventListener('click', (event) => {
    if (state.addingBox) return;
    event.stopPropagation();
    state.freeBoxes = state.freeBoxes.filter((box) => box.id !== group.dataset.id);
    renderBoxEditor();
  }));
}

const boxOverlay = $('#box-overlay');
boxOverlay.addEventListener('pointerdown', (event) => {
  if (!state.addingBox || !state.workCanvas) return;
  event.preventDefault();
  state.drawStart = editorPoint(event);
  boxOverlay.setPointerCapture(event.pointerId);
});
boxOverlay.addEventListener('pointermove', (event) => {
  if (!state.addingBox || !state.drawStart) return;
  const point = editorPoint(event);
  drawDraftBox(state.drawStart, point);
});
const finishBox = (event) => {
  if (!state.addingBox || !state.drawStart) return;
  const point = editorPoint(event);
  const x = Math.min(state.drawStart.x, point.x), y = Math.min(state.drawStart.y, point.y);
  const w = Math.abs(point.x - state.drawStart.x), h = Math.abs(point.y - state.drawStart.y);
  state.drawStart = null;
  try { boxOverlay.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
  if (w > state.workCanvas.width * .025 && h > state.workCanvas.height * .018) {
    state.freeBoxes.push({ x, y, w, h, id: `manual-${Date.now()}-${state.freeBoxes.length}` });
  }
  renderBoxEditor();
};
boxOverlay.addEventListener('pointerup', finishBox);
boxOverlay.addEventListener('pointercancel', finishBox);

function editorPoint(event) {
  const rect = boxOverlay.getBoundingClientRect();
  return {
    x: clamp((event.clientX - rect.left) / rect.width * state.workCanvas.width, 0, state.workCanvas.width),
    y: clamp((event.clientY - rect.top) / rect.height * state.workCanvas.height, 0, state.workCanvas.height),
  };
}
function drawDraftBox(start, end) {
  renderBoxEditor();
  const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  rect.classList.add('draft-box');
  rect.setAttribute('x', Math.min(start.x, end.x));
  rect.setAttribute('y', Math.min(start.y, end.y));
  rect.setAttribute('width', Math.abs(start.x - end.x));
  rect.setAttribute('height', Math.abs(start.y - end.y));
  boxOverlay.appendChild(rect);
}
function setAddBoxMode(enabled) {
  state.addingBox = enabled;
  $('#btn-add-box').classList.toggle('primary', enabled);
  $('#btn-add-box').textContent = enabled ? '完成补框' : '补框';
  $('#box-editor').classList.toggle('adding', enabled);
  $('#editor-hint').textContent = enabled ? '在漏掉的字上按住并拖出矩形；完成后点“完成补框”。' : '绿色框会进入点评图。误框直接点一下删除。';
}

async function composeFreeReview() {
  const count = state.freeBoxes.length;
  if (!count) { toast('至少需要一个字框'); return; }
  if (count > 50) { toast('一次最多 50 字，请先删除多余框'); return; }
  const mode = $('#free-order').value;
  const { canvas } = composeReviewSheet(state.workCanvas, state.freeBoxes, mode);
  state.shareCanvas = canvas;
  const preview = $('#share-canvas');
  preview.width = canvas.width;
  preview.height = canvas.height;
  preview.getContext('2d').drawImage(canvas, 0, 0);
  $('#share-prompt').value = reviewPrompt(count);
  state.shareFile = await canvasToFile(canvas, `inkmate-${Date.now()}.jpg`);
  const canShare = Boolean(navigator.share && state.shareFile && (!navigator.canShare || navigator.canShare({ files: [state.shareFile] })));
  $('#btn-share-doubao').hidden = !canShare;
  $('#share-note').textContent = canShare
    ? '系统分享菜单由手机控制；如果没有豆包，请先保存图片，再到豆包里上传。'
    : '当前浏览器不支持文件分享。请保存图片、复制提示词，再打开豆包上传。';
  show('free-share');
}

async function shareReviewImage() {
  if (!state.shareFile || !navigator.share) return;
  const prompt = $('#share-prompt').value;
  await copyText(prompt);
  try {
    await navigator.share({ files: [state.shareFile], text: prompt, title: '书法陪练 · 曹全碑点评' });
    toast('已打开分享菜单；提示词也已复制');
  } catch (error) {
    if (error.name !== 'AbortError') toast('分享失败，请保存图片后手动上传');
  }
}
function saveReviewImage() {
  if (!state.shareFile) return;
  const url = URL.createObjectURL(state.shareFile);
  const link = document.createElement('a');
  link.href = url;
  link.download = state.shareFile.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast('点评图已保存；记得再复制提示词');
}
function canvasToFile(canvas, name) {
  return new Promise((resolve) => canvas.toBlob((blob) => {
    resolve(blob ? new File([blob], name, { type: 'image/jpeg' }) : null);
  }, 'image/jpeg', .9));
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {
    const area = $('#share-prompt');
    area.focus(); area.select();
    try { return document.execCommand('copy'); } catch { return false; }
  }
}

// ---------------------------------------------------------------- AI pipeline
async function runAnalysis() {
  if (!state.workCanvas) return;
  if (!$('#ai-consent').checked) { toast('请先确认照片会发送给 AI'); return; }
  if (!hasAiService()) {
    toast('还没有配置 AI 服务');
    show('settings');
    return;
  }

  const runId = ++state.runId;
  show('analyzing');
  progress(0.04, '正在整理照片', '压缩图片 · 准备 AI 识别');
  await tick(80);

  try {
    progress(0.1, '正在识别这页写了什么', '寻找手写字 · 判断顺序 · 识别文字');
    const recognition = await recognizePage(state.photoUrl);
    ensureActive(runId);
    if (!recognition.characters.length) throw new Error('没有识别到手写汉字');

    const cells = recognition.characters.map((item, index) => recognitionToCell(item, index, state.workCanvas));
    progress(0.27, `已识别 ${cells.length} 字`, '正在匹配《曹全碑》同字参考');
    await attachReferenceMetadata(cells);
    ensureActive(runId);

    const evaluable = cells.filter((cell) => cell.recognitionConfidence >= 0.58);
    const styleRefs = await getStyleReferences();
    const batchSize = 6;
    for (let offset = 0; offset < evaluable.length; offset += batchSize) {
      ensureActive(runId);
      const batch = evaluable.slice(offset, offset + batchSize);
      progress(0.3 + 0.62 * (offset / Math.max(1, evaluable.length)), `正在评价第 ${offset + 1}–${Math.min(offset + batch.length, evaluable.length)} 字`, 'AI 对照结体、笔画、布白和曹碑风格');
      const payload = await Promise.all(batch.map(makeEvaluationItem));
      let reviews;
      try {
        reviews = await evaluateBatch(payload, styleRefs);
      } catch (error) {
        console.error('batch evaluation failed', error);
        reviews = batch.map((cell) => ({ id: cell.id, score: null, subs: null, strength: { region: '整体', text: '这一批暂未完成评价。' }, issue: { region: '整体', text: 'AI 评价请求失败。', action: '稍后点开单字重新评价。' }, confidence: 0 }));
      }
      reviews.forEach((review) => {
        const cell = cells.find((candidate) => candidate.id === review.id);
        if (cell) applyReview(cell, review);
      });
      await tick(20);
    }
    ensureActive(runId);

    cells.filter((cell) => cell.recognitionConfidence < 0.58).forEach((cell) => {
      cell.score = null;
      cell.verdict = '识别待确认';
      cell.issue = { region: '整体', text: 'AI 对这个字的识别把握不足。', action: '先确认正确的字，再重新评价。' };
    });

    state.result = summarizeResult(cells, recognition);
    state.pageCanvas = state.workCanvas;
    state.currentPageId = Date.now();
    progress(1, '评价完成', '正在绘制整页批注');
    await tick(140);
    renderResult();
    show('result');
    await saveCurrentPage();
  } catch (error) {
    if (error.message === 'CANCELLED') return;
    console.error(error);
    toast(humanAiError(error), 4000);
    show('capture');
  }
}

function ensureActive(id) {
  if (id !== state.runId) throw new Error('CANCELLED');
}
function humanAiError(error) {
  const message = String(error?.message || '未知错误');
  if (message.includes('没有识别')) return 'AI 没找到可辨认的手写字，请换一张更清楚的照片';
  if (/401|403|key|auth/i.test(message)) return 'AI 鉴权失败，请检查网关或 API Key';
  if (/429|rate/i.test(message)) return 'AI 请求太频繁，请稍后再试';
  return `AI 分析失败：${message.slice(0, 100)}`;
}
function progress(value, title, subtitle) {
  $('#analyze-bar').style.width = `${Math.round(value * 100)}%`;
  $('#analyze-title').textContent = title;
  $('#analyze-sub').textContent = subtitle;
}

function recognitionToCell(item, index, canvas) {
  const [nx, ny, nw, nh] = item.bbox;
  const padX = Math.min(18, canvas.width * 0.008);
  const padY = Math.min(18, canvas.height * 0.008);
  const x = clamp((nx / 1000) * canvas.width - padX, 0, canvas.width - 2);
  const y = clamp((ny / 1000) * canvas.height - padY, 0, canvas.height - 2);
  const right = clamp(((nx + nw) / 1000) * canvas.width + padX, x + 2, canvas.width);
  const bottom = clamp(((ny + nh) / 1000) * canvas.height + padY, y + 2, canvas.height);
  return {
    i: index,
    id: item.id,
    rect: { x, y, w: right - x, h: bottom - y },
    meta: { i: null, char: item.character, pinyin: item.pinyin || '' },
    recognitionConfidence: item.confidence,
    candidates: item.candidates,
    referenceType: 'style_only',
    score: null,
    subs: null,
    strength: null,
    issue: null,
    verdict: item.confidence < 0.58 ? '识别待确认' : '等待 AI 评价',
    region: { x: 0.5, y: 0.5 },
  };
}
async function attachReferenceMetadata(cells) {
  for (const cell of cells) {
    const index = firstIndexOfChar(cell.meta.char);
    if (Number.isInteger(index)) {
      cell.meta.i = index;
      cell.referenceType = 'exact';
      const meta = allChars()[index];
      if (!cell.meta.pinyin) cell.meta.pinyin = meta?.pinyin || '';
    }
  }
}
async function makeEvaluationItem(cell) {
  const student = cropCell(state.pageCanvas, cell.rect, 420).toDataURL('image/jpeg', 0.84);
  const reference = cell.referenceType === 'exact' ? await referenceDataUrl(cell.meta.i) : null;
  return { id: cell.id, character: cell.meta.char, recognitionConfidence: cell.recognitionConfidence, student, reference };
}
async function referenceDataUrl(index) {
  if (refDataCache.has(index)) return refDataCache.get(index);
  const promise = fetch(rawUrl(index)).then(async (res) => {
    if (!res.ok) throw new Error('原碑图片加载失败');
    const blob = await res.blob();
    return blobToDataUrl(blob);
  });
  refDataCache.set(index, promise);
  return promise;
}
function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}
async function getStyleReferences() {
  if (state.styleReferences) return state.styleReferences;
  const wanted = ['君', '全', '曹', '碑'];
  const refs = [];
  for (const character of wanted) {
    const index = firstIndexOfChar(character);
    if (Number.isInteger(index)) refs.push({ character, image: await referenceDataUrl(index) });
  }
  state.styleReferences = refs;
  return refs;
}
function applyReview(cell, review) {
  cell.score = Number.isFinite(review.score) ? review.score : null;
  cell.subs = review.subs;
  cell.strength = review.strength;
  cell.issue = review.issue;
  cell.aiConfidence = review.confidence;
  cell.referenceType = cell.meta.i != null ? 'exact' : 'style_only';
  cell.verdict = review.issue?.text || 'AI 已完成评价';
  cell.positive = review.strength?.text || '';
  cell.issues = review.issue ? [{ short: review.issue.region || '重点', text: `${review.issue.text}${review.issue.action ? ` ${review.issue.action}` : ''}` }] : [];
  cell.region = regionPoint(review.issue?.region);
}
function regionPoint(region) {
  return ({ 左上: { x: .22, y: .22 }, 上: { x: .5, y: .22 }, 右上: { x: .78, y: .22 }, 左: { x: .22, y: .5 }, 中: { x: .5, y: .5 }, 右: { x: .78, y: .5 }, 左下: { x: .22, y: .78 }, 下: { x: .5, y: .78 }, 右下: { x: .78, y: .78 }, 整体: { x: .5, y: .5 } })[region] || { x: .5, y: .5 };
}
function summarizeResult(cells, recognition = {}) {
  const scored = cells.filter((cell) => Number.isFinite(cell.score));
  const total = scored.length ? Math.round(scored.reduce((sum, cell) => sum + cell.score, 0) / scored.length) : 0;
  const recognizedText = cells.slice(0, 12).map((cell) => cell.meta.char).join('');
  return {
    cells,
    title: `AI 识别 · ${recognizedText}${cells.length > 12 ? '…' : ''}`,
    layout: recognition.layout || 'mixed',
    summary: recognition.summary || '',
    count: cells.length,
    total,
    scored: scored.length,
    good: scored.filter((cell) => cell.score >= 80).length,
    mid: scored.filter((cell) => cell.score >= 65 && cell.score < 80).length,
    bad: scored.filter((cell) => cell.score < 65).length,
    uncertain: cells.filter((cell) => cell.recognitionConfidence < 0.58).length,
    noted: [...scored].sort((a, b) => a.score - b.score),
    date: Date.now(),
  };
}

// ---------------------------------------------------------------- result
function renderResult() {
  const result = state.result;
  if (!result || !state.pageCanvas) return;
  $('#result-title').textContent = result.title || 'AI 逐字批注';
  const parts = [`识别 ${result.cells.length} 字`, `${result.scored} 字已评价`];
  if (result.uncertain) parts.push(`${result.uncertain} 字待确认`);
  $('#result-sub').textContent = parts.join(' · ');
  const score = $('#result-score');
  score.className = `result-score ${scoreClass(result.total)}`;
  score.innerHTML = `<b>${result.scored ? result.total : '--'}</b><span>总评</span>`;

  const canvas = $('#result-canvas');
  canvas.width = state.pageCanvas.width;
  canvas.height = state.pageCanvas.height;
  canvas.getContext('2d').drawImage(state.pageCanvas, 0, 0);
  drawResultOverlay();
  renderNotes();
}
function drawResultOverlay() {
  const result = state.result;
  const host = $('#result-overlay');
  const width = state.pageCanvas.width;
  const height = state.pageCanvas.height;
  let svg = `<svg viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">`;
  for (const cell of result.cells) {
    const rect = cell.rect;
    const uncertain = cell.recognitionConfidence < 0.58;
    const cls = uncertain ? 'frame-uncertain' : cell.score >= 80 ? 'frame-good' : cell.score >= 65 ? 'frame-mid' : 'frame-low';
    svg += `<g class="cell-hit" data-cell="${cell.i}"><rect class="${cls}" x="${rect.x}" y="${rect.y}" width="${rect.w}" height="${rect.h}" rx="4"/>`;
    const label = `${escapeHtml(cell.meta.char)}${uncertain ? '?' : ''}${Number.isFinite(cell.score) ? ` · ${cell.score}` : ''}`;
    const labelWidth = Math.max(42, Math.min(120, 18 + label.length * 18));
    const ly = Math.max(2, rect.y - 25);
    svg += `<rect class="label-bg ${cls}" x="${rect.x}" y="${ly}" width="${labelWidth}" height="24" rx="3"/><text class="cell-label" x="${rect.x + 7}" y="${ly + 17}">${label}</text>`;
    svg += `<rect class="hit-target" x="${rect.x - 5}" y="${rect.y - 28}" width="${rect.w + 10}" height="${rect.h + 33}"/></g>`;
  }
  svg += '</svg>';
  host.innerHTML = svg;
  host.querySelectorAll('.cell-hit').forEach((group) => group.addEventListener('click', () => openDetail(Number(group.dataset.cell))));
}
function renderNotes() {
  const result = state.result;
  const list = $('#notes');
  list.innerHTML = '';
  $('#notes-count').textContent = `${result.cells.length} 字`;
  $('#result-empty').hidden = result.cells.length > 0;
  const ordered = [
    ...result.cells.filter((cell) => cell.recognitionConfidence < 0.58),
    ...result.cells.filter((cell) => cell.recognitionConfidence >= 0.58).sort((a, b) => (a.score ?? 999) - (b.score ?? 999)),
  ];
  ordered.forEach((cell, index) => {
    const uncertain = cell.recognitionConfidence < 0.58;
    const li = document.createElement('li');
    const text = uncertain ? '识别不确定，点开确认后再评价' : (cell.issue?.text || '这一字暂未完成评价');
    li.innerHTML = `<button type="button"><span class="no">${index + 1}</span><span class="txt"><b>${escapeHtml(cell.meta.char)}${uncertain ? '?' : ''}</b>${escapeHtml(text)}</span><span class="sc ${scoreClass(cell.score)}">${Number.isFinite(cell.score) ? cell.score : '确认'}</span></button>`;
    li.querySelector('button').addEventListener('click', () => openDetail(cell.i));
    list.appendChild(li);
  });
}

// ---------------------------------------------------------------- detail
async function openDetail(index) {
  const cell = state.result?.cells[index];
  if (!cell) return;
  state.detailIndex = index;
  state.detailCell = cell;
  state.detailAnalysis = null;
  $('#detail-char').textContent = cell.meta.char;
  $('#recognized-char').textContent = cell.meta.char;
  $('#detail-meta').textContent = `${cell.meta.pinyin || '拼音未识别'} · AI 识别`;
  $('#detail-verdict').textContent = cell.recognitionConfidence < 0.58 ? '请先确认识别结果' : (cell.issue?.text || '等待评价');
  $('#recognition-confidence').textContent = `识别置信度 ${Math.round(cell.recognitionConfidence * 100)}%`;
  $('#recognition-card').classList.toggle('uncertain', cell.recognitionConfidence < 0.78);
  $('#correction-box').hidden = true;
  renderCandidates(cell);
  renderDetailScore(cell);
  renderDetailNotes(cell);
  await renderDetailVisuals(cell);
  show('detail');
}
function renderCandidates(cell) {
  const host = $('#candidate-list');
  host.innerHTML = '';
  cell.candidates?.forEach((candidate) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = candidate;
    button.addEventListener('click', () => { $('#correct-char-input').value = candidate; });
    host.appendChild(button);
  });
}
function renderDetailScore(cell) {
  const score = $('#detail-score');
  score.className = `result-score ${scoreClass(cell.score)}`;
  score.innerHTML = `<b>${Number.isFinite(cell.score) ? cell.score : '--'}</b><span>单字</span>`;
  const values = cell.subs ? [cell.subs.structure, cell.subs.strokes, cell.subs.whitespace, cell.subs.style] : [0, 0, 0, 0];
  $$('#detail-bars .bar').forEach((row, i) => {
    row.querySelector('b').style.width = `${values[i] || 0}%`;
    row.querySelector('b').className = scoreClass(values[i]);
    row.querySelector('em').textContent = values[i] || '--';
  });
  $('#reference-note').innerHTML = cell.referenceType === 'exact'
    ? `<b>原碑有同字。</b>AI 对照本地《曹全碑》拓本评价；叠合图只是几何辅助。`
    : `<b>原碑无同字。</b>本次只按《曹全碑》的整体隶书风格与该字自身结构评价，不伪造同字参考。`;
}
function renderDetailNotes(cell) {
  const host = $('#detail-notes');
  host.innerHTML = '';
  if (cell.recognitionConfidence < 0.58) {
    addDetailNote(host, '先确认这个字', 'AI 对识别结果把握不足。选候选字或输入正确的字后，会只重新评价这一格。', '');
    return;
  }
  addDetailNote(host, '值得保留', cell.strength?.text || '这一字有可继续保留的部分。', 'good');
  addDetailNote(host, `最需要改 · ${cell.issue?.region || '整体'}`, cell.issue?.text || '局部关系还可以更准确。', '');
  addDetailNote(host, '下一遍怎么写', cell.issue?.action || '放慢一遍，先校准结构再完成笔画。', 'action');
  if (cell.aiConfidence != null) addDetailNote(host, '评价把握', `AI 对这条评价的置信度约为 ${Math.round(cell.aiConfidence * 100)}%。`, 'muted');
}
function addDetailNote(host, title, text, cls) {
  const div = document.createElement('div');
  div.className = `detail-note ${cls}`;
  div.innerHTML = `<b>${escapeHtml(title)}：</b>${escapeHtml(text)}`;
  host.appendChild(div);
}
async function renderDetailVisuals(cell) {
  const cellCanvas = cropCell(state.pageCanvas, cell.rect, 420);
  drawCanvasImage($('#detail-user'), cellCanvas);
  $('#detail-heat-box').hidden = true;
  $('#heat-legend').hidden = true;
  $('#btn-detail-heat').hidden = cell.referenceType !== 'exact';
  $('#btn-detail-heat').textContent = '叠合偏差';

  if (cell.referenceType === 'exact' && Number.isInteger(cell.meta.i)) {
    $('#detail-ref-caption').textContent = `《曹全碑》同字「${cell.meta.char}」`;
    await drawRawReference($('#detail-ref'), cell.meta.i);
    try {
      const glyph = await loadGlyphImage(cell.meta.i);
      state.detailAnalysis = await analyzeCell(cellCanvas, glyph, cell.meta);
      drawHeat(state.detailAnalysis);
    } catch { state.detailAnalysis = null; }
  } else {
    $('#detail-ref-caption').textContent = '《曹全碑》风格参考';
    await drawStyleReferenceGrid($('#detail-ref'));
    clearCanvas($('#detail-heat'));
  }
}
function drawCanvasImage(canvas, image) {
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fffdf7'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
}
async function drawRawReference(canvas, index) {
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fffdf7'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  try {
    const image = await loadImage(rawUrl(index));
    const scale = Math.min(canvas.width / image.width, canvas.height / image.height);
    const width = image.width * scale, height = image.height * scale;
    ctx.drawImage(image, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
  } catch { /* keep blank */ }
}
async function drawStyleReferenceGrid(canvas) {
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fffdf7'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  const refs = await getStyleReferences();
  for (let i = 0; i < Math.min(4, refs.length); i++) {
    const image = await loadImage(refs[i].image);
    const x = (i % 2) * canvas.width / 2, y = Math.floor(i / 2) * canvas.height / 2;
    ctx.drawImage(image, x + 4, y + 4, canvas.width / 2 - 8, canvas.height / 2 - 8);
  }
}
function clearCanvas(canvas) {
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fffdf7'; ctx.fillRect(0, 0, canvas.width, canvas.height);
}
function drawHeat(analysis) {
  const canvas = $('#detail-heat');
  if (!analysis?.ink || !analysis?.ref) { clearCanvas(canvas); return; }
  const size = analysis.S || 200;
  const du = distanceMap(analysis.ink, size);
  const dr = distanceMap(analysis.ref, size);
  const ctx = canvas.getContext('2d');
  const image = ctx.createImageData(canvas.width, canvas.height);
  const scale = canvas.width / size;
  for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
    const sx = Math.min(size - 1, Math.floor(x / scale));
    const sy = Math.min(size - 1, Math.floor(y / scale));
    const i = sy * size + sx;
    let [r, g, b] = [250, 246, 236];
    if (analysis.ink[i] && dr[i] > 5) [r, g, b] = [163, 58, 44];
    else if (analysis.ref[i] && du[i] > 4) [r, g, b] = [63, 95, 138];
    else if (analysis.ink[i]) [r, g, b] = [32, 26, 21];
    else if (analysis.ref[i]) [r, g, b] = [79, 125, 104];
    const j = (y * canvas.width + x) * 4;
    image.data[j] = r; image.data[j + 1] = g; image.data[j + 2] = b; image.data[j + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
}
function distanceMap(mask, size) {
  const inf = 1e9;
  const out = new Float32Array(size * size);
  for (let i = 0; i < out.length; i++) out[i] = mask[i] ? 0 : inf;
  const diag = 1.4142;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x;
    if (x) out[i] = Math.min(out[i], out[i - 1] + 1);
    if (y) {
      out[i] = Math.min(out[i], out[i - size] + 1);
      if (x) out[i] = Math.min(out[i], out[i - size - 1] + diag);
      if (x < size - 1) out[i] = Math.min(out[i], out[i - size + 1] + diag);
    }
  }
  for (let y = size - 1; y >= 0; y--) for (let x = size - 1; x >= 0; x--) {
    const i = y * size + x;
    if (x < size - 1) out[i] = Math.min(out[i], out[i + 1] + 1);
    if (y < size - 1) {
      out[i] = Math.min(out[i], out[i + size] + 1);
      if (x < size - 1) out[i] = Math.min(out[i], out[i + size + 1] + diag);
      if (x) out[i] = Math.min(out[i], out[i + size - 1] + diag);
    }
  }
  return out;
}

$('#btn-detail-heat').addEventListener('click', () => {
  const box = $('#detail-heat-box');
  box.hidden = !box.hidden;
  $('#heat-legend').hidden = box.hidden;
  $('#btn-detail-heat').textContent = box.hidden ? '叠合偏差' : '收起偏差';
});
$('#btn-correct-char').addEventListener('click', () => {
  const cell = state.detailCell;
  $('#correct-char-input').value = cell?.meta.char || '';
  $('#correction-box').hidden = false;
  $('#correct-char-input').focus();
});
$('#btn-cancel-correction').addEventListener('click', () => { $('#correction-box').hidden = true; });
$('#correction-box').addEventListener('submit', async (event) => {
  event.preventDefault();
  const match = $('#correct-char-input').value.match(/[㐀-鿿豈-﫿]/u);
  if (!match) { toast('请输入一个汉字'); return; }
  await correctAndReevaluate(match[0]);
});
async function correctAndReevaluate(character) {
  const cell = state.detailCell;
  if (!cell) return;
  $('#correction-box').hidden = true;
  toast(`正在按「${character}」重新评价…`, 5000);
  cell.meta.char = character;
  cell.recognitionConfidence = 1;
  cell.candidates = [character, ...(cell.candidates || []).filter((item) => item !== character)].slice(0, 4);
  const index = firstIndexOfChar(character);
  cell.meta.i = Number.isInteger(index) ? index : null;
  cell.referenceType = Number.isInteger(index) ? 'exact' : 'style_only';
  if (Number.isInteger(index)) cell.meta.pinyin = allChars()[index]?.pinyin || cell.meta.pinyin;
  try {
    const [review] = await evaluateBatch([await makeEvaluationItem(cell)], await getStyleReferences());
    applyReview(cell, review);
    state.result = { ...summarizeResult(state.result.cells, state.result), date: state.result.date, title: state.result.title };
    renderResult();
    await openDetail(cell.i);
    await saveCurrentPage();
    toast('已按修正后的字重新评价');
  } catch (error) {
    toast(humanAiError(error), 4000);
    await openDetail(cell.i);
  }
}
$('#btn-detail-flag').addEventListener('click', () => {
  const cell = state.detailCell;
  if (!cell) return;
  try {
    const flags = JSON.parse(localStorage.getItem('inkmate_flags') || '[]');
    flags.push({ ts: Date.now(), pageId: state.currentPageId, char: cell.meta.char, score: cell.score, subs: cell.subs, issue: cell.issue });
    localStorage.setItem('inkmate_flags', JSON.stringify(flags.slice(-300)));
    toast('已记为待校准样本，只存在本机');
  } catch { toast('本机存储不可用，这条没记下'); }
});

// ---------------------------------------------------------------- persistence
function makeThumb(canvas) {
  const thumb = makeCanvas(180, 222);
  const ctx = thumb.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, thumb.width, thumb.height);
  const scale = Math.min(thumb.width / canvas.width, thumb.height / canvas.height);
  const width = canvas.width * scale, height = canvas.height * scale;
  ctx.drawImage(canvas, (thumb.width - width) / 2, (thumb.height - height) / 2, width, height);
  return thumb.toDataURL('image/jpeg', 0.72);
}
async function saveCurrentPage() {
  if (!state.result || !state.pageCanvas) return;
  try {
    await savePage({
      id: state.currentPageId,
      date: state.result.date,
      title: state.result.title,
      count: state.result.cells.length,
      total: state.result.total,
      good: state.result.good,
      mid: state.result.mid,
      bad: state.result.bad,
      uncertain: state.result.uncertain,
      width: state.pageCanvas.width,
      height: state.pageCanvas.height,
      thumb: makeThumb(state.pageCanvas),
      sheet: state.pageCanvas.toDataURL('image/jpeg', 0.82),
      cells: state.result.cells.map(stripCell),
    });
    renderRecent();
  } catch (error) { console.error('save failed', error); }
}
async function renderHistory() {
  try { state.history = await listPages(); } catch { state.history = []; }
  const list = $('#history-list');
  list.innerHTML = '';
  $('#history-empty').hidden = Boolean(state.history.length);
  state.history.forEach((page) => list.appendChild(historyRow(page, 'history-card')));
}
async function openHistoryPage(id) {
  const record = await getPage(id);
  if (!record) { toast('这条记录找不到了'); return; }
  const image = await loadImage(record.sheet);
  const canvas = makeCanvas(record.width || image.width, record.height || image.height);
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  state.pageCanvas = canvas;
  state.workCanvas = canvas;
  state.currentPageId = record.id;
  const cells = (record.cells || []).map((cell, index) => ({
    ...cell,
    i: Number.isInteger(cell.i) ? cell.i : index,
    id: cell.id || `legacy-${index + 1}`,
    recognitionConfidence: Number.isFinite(cell.recognitionConfidence) ? cell.recognitionConfidence : 1,
    candidates: cell.candidates?.length ? cell.candidates : [cell.meta?.char].filter(Boolean),
    referenceType: cell.referenceType || (Number.isInteger(cell.meta?.i) ? 'exact' : 'style_only'),
    strength: cell.strength || (cell.positive ? { region: '整体', text: cell.positive } : null),
    issue: cell.issue || (cell.issues?.[0] ? { region: cell.issues[0].short || '整体', text: cell.issues[0].text, action: '' } : null),
  }));
  state.result = summarizeResult(cells, { layout: 'mixed' });
  state.result.title = record.title;
  state.result.date = record.date;
  renderResult();
  show('result');
}

// ---------------------------------------------------------------- settings and wiring
function fillSettings() {
  const settings = getAiSettings();
  $('#set-gateway').value = settings.gateway || import.meta.env.VITE_AI_GATEWAY_URL || '';
  $('#set-ark-key').value = settings.key || '';
  $('#set-ark-model').value = settings.model || '';
  $('#set-ark-url').value = settings.url || 'https://ark.cn-beijing.volces.com/api/v3/chat/completions';
  const status = $('#ai-service-status');
  if (settings.gateway || import.meta.env.VITE_AI_GATEWAY_URL) status.textContent = '已配置安全网关。照片经网关转发给视觉模型，密钥不会暴露在网页中。';
  else if (settings.key && settings.model) status.textContent = '当前使用本机保存的方舟 Key 直连，仅适合开发测试。';
  else status.textContent = '尚未配置 AI 服务。保存网关地址，或在开发测试区填写自己的方舟 Key 与视觉模型接入点。';
}
$('#btn-save-settings').addEventListener('click', () => {
  saveAiSettings({
    gateway: $('#set-gateway').value.trim(),
    key: $('#set-ark-key').value.trim(),
    model: $('#set-ark-model').value.trim(),
    url: $('#set-ark-url').value.trim(),
  });
  fillSettings();
  toast(hasAiService() ? 'AI 设置已保存，可以开始识字' : '已保存，但 AI 服务还未配置完整');
});
$('#btn-clear-data').addEventListener('click', async () => {
  if (!confirm('确定清空本机全部练习记录？')) return;
  await clearPages();
  try { localStorage.removeItem('inkmate_flags'); } catch { /* ignore */ }
  state.history = [];
  renderRecent();
  renderHistory();
  toast('已清空本地记录');
});
$('#btn-free-home').addEventListener('click', () => {
  state.flowMode = 'free';
  show('capture');
  $('.free-choice').classList.add('recommended');
  $('.ai-choice').classList.remove('recommended');
});
$('#btn-ai-home').addEventListener('click', () => {
  state.flowMode = 'ai';
  show('capture');
  $('.ai-choice').classList.add('recommended');
  $('.free-choice').classList.remove('recommended');
});
$('#btn-all-history').addEventListener('click', () => show('history'));
$('#btn-result-home').addEventListener('click', () => show('home'));
$('#btn-result-new').addEventListener('click', () => {
  $('#dropzone').hidden = false;
  $('#capture-stage').hidden = true;
  state.workCanvas = null;
  show('capture');
});

function clamp(value, low, high) { return Math.max(low, Math.min(high, value)); }

async function boot() {
  try { state.chars = await loadChars(); } catch (error) {
    console.error(error); toast('《曹全碑》本地字库加载失败，请刷新页面'); return;
  }
  // Carry forward a key the same browser may have saved in the v1 app.
  try {
    const current = getAiSettings();
    const legacy = JSON.parse(localStorage.getItem('inkmate.settings.v1') || '{}');
    if (!current.key && legacy.key) {
      saveAiSettings({ ...current, key: legacy.key, model: current.model || legacy.model || '', url: current.url || legacy.url || '' });
    }
  } catch { /* ignore unavailable or malformed browser storage */ }
  const envGateway = import.meta.env.VITE_AI_GATEWAY_URL;
  if (envGateway) {
    const settings = getAiSettings();
    if (!settings.gateway) saveAiSettings({ ...settings, gateway: envGateway });
  }
  await renderRecent();
  show('home');
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {});
  }
}
boot();
