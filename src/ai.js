const SETTINGS_KEY = 'inkmate.ai.v2';
const DEFAULT_ARK_URL = 'https://ark.cn-beijing.volces.com/api/v3/chat/completions';

export function getAiSettings() {
  try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'); } catch { return {}; }
}

export function saveAiSettings(settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

export function hasAiService() {
  const s = getAiSettings();
  return Boolean((s.gateway && /^https?:\/\//.test(s.gateway)) || (s.key && s.model));
}

export async function recognizePage(image) {
  const data = await callAi('recognize', { image });
  const chars = Array.isArray(data.characters) ? data.characters : [];
  return {
    layout: ['horizontal', 'vertical', 'mixed'].includes(data.layout) ? data.layout : 'mixed',
    summary: cleanText(data.summary, 120),
    characters: chars.slice(0, 50).map((item, i) => normalizeRecognition(item, i)).filter(Boolean),
  };
}

export async function evaluateBatch(items, styleReferences = []) {
  const data = await callAi('evaluate', { items, styleReferences });
  const rows = Array.isArray(data.results) ? data.results : [];
  const byId = new Map(rows.map((row) => [String(row.id), normalizeEvaluation(row)]));
  return items.map((item) => ({ id: item.id, ...(byId.get(String(item.id)) || fallbackEvaluation()) }));
}

async function callAi(action, payload) {
  const s = getAiSettings();
  if (s.gateway) {
    const res = await fetchWithTimeout(s.gateway, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...payload }),
    });
    return readResponse(res);
  }
  if (!s.key || !s.model) {
    const err = new Error('AI_SERVICE_NOT_CONFIGURED');
    err.code = 'AI_SERVICE_NOT_CONFIGURED';
    throw err;
  }

  const content = action === 'recognize'
    ? recognitionContent(payload.image)
    : evaluationContent(payload.items, payload.styleReferences);
  const res = await fetchWithTimeout(s.url || DEFAULT_ARK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.key}` },
    body: JSON.stringify({
      model: s.model,
      messages: [
        { role: 'system', content: systemPrompt(action) },
        { role: 'user', content },
      ],
      response_format: { type: 'json_object' },
      temperature: 0.1,
      max_tokens: action === 'recognize' ? 5000 : 6000,
    }),
  });
  const json = await readResponse(res);
  const raw = json.choices?.[0]?.message?.content ?? json.output_text ?? json;
  return parseJson(raw);
}

async function fetchWithTimeout(url, options, timeoutMs = 120000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('AI 请求超时，请稍后重试');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function readResponse(res) {
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { message: text.slice(0, 300) }; }
  if (!res.ok) {
    const message = body?.error?.message || body?.message || `HTTP ${res.status}`;
    throw new Error(message);
  }
  return body;
}

function parseJson(value) {
  if (value && typeof value === 'object') return value;
  const text = String(value || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(text); } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(text.slice(start, end + 1));
    throw new Error('AI 返回的内容不是有效 JSON');
  }
}

function systemPrompt(action) {
  if (action === 'recognize') {
    return '你是书法练习页识别器。只识别照片中由练习者手写的汉字，不把印刷标题、格线、印章、页码或批注当成练习字。必须只返回 JSON。';
  }
  return '你是研究汉隶《曹全碑》的书法老师。必须根据图像本身评价，不要照抄输入提示，不虚构原碑中不存在的同字。只返回 JSON。';
}

function recognitionContent(image) {
  return [
    {
      type: 'text',
      text: `识别这张练字照片中的手写汉字并定位。支持米字格、方格、竖排、横排、混排和无格纸。\n
要求：\n
1. 按自然阅读顺序返回，最多 50 字。\n
2. bbox 使用整张输入图片的归一化坐标 [x,y,w,h]，范围 0–1000，框要包住单字墨迹及少量留白。\n
3. character 只放一个最可能的汉字；不确定时 candidates 给 2–4 个不同候选。\n
4. confidence 为 0–1。无法可靠识别也要给候选，不要根据《曹全碑》原文顺序猜字。\n
5. 不识别空格、印刷范字、格线、标题、印章或批注。\n
返回 JSON：{"layout":"horizontal|vertical|mixed","summary":"一句页面说明","characters":[{"id":"c1","bbox":[0,0,100,100],"character":"字","pinyin":"zi","confidence":0.9,"candidates":["字"]}]}`,
    },
    { type: 'image_url', image_url: { url: image, detail: 'high' } },
  ];
}

function evaluationContent(items, styleReferences) {
  const content = [{
    type: 'text',
    text: `下面是 ${items.length} 个待评价的手写单字。每个 S 图都是学生字；如果紧跟 R 图，则 R 是《曹全碑》中的同字原碑。没有 R 图的字在《曹全碑》中无同字，只能按曹全碑整体风格评价。\n
评分量表：结体 30%、笔画形态 30%、布白 20%、曹全碑风格 20%。总分必须按这四项加权计算。重点观察扁方字势、横向舒展、重心、部件比例、疏密、转折、波磔和收笔。只根据静态照片可见证据评价，不声称判断笔顺、中锋、提按过程或气韵。\n
每字给一个明确优点、一个最需要改的问题和一个可执行动作。region 只能是 左上/上/右上/左/中/右/左下/下/右下/整体。没有原碑同字时 reference_type 必须为 style_only，且不得说“与原碑同字相比”。\n
返回 JSON：{"results":[{"id":"c1","recognized_character":"字","reference_type":"exact|style_only","scores":{"structure":80,"strokes":80,"whitespace":80,"style":80,"total":80},"strength":{"region":"中","text":"..."},"primary_issue":{"region":"上","text":"...","action":"..."},"confidence":0.85}]}`,
  }];

  for (const item of items) {
    content.push({ type: 'text', text: `S ${item.id}｜识别字：${item.character}｜识别置信度：${round(item.recognitionConfidence)}｜${item.reference ? '下一张 R 为原碑同字' : '原碑无同字'}` });
    content.push({ type: 'image_url', image_url: { url: item.student, detail: 'high' } });
    if (item.reference) {
      content.push({ type: 'text', text: `R ${item.id}｜《曹全碑》同字参考` });
      content.push({ type: 'image_url', image_url: { url: item.reference, detail: 'high' } });
    }
  }
  if (items.some((item) => !item.reference) && styleReferences.length) {
    content.push({ type: 'text', text: '以下是《曹全碑》整体风格参考，只供原碑无同字的项目判断隶书风格：' });
    for (const ref of styleReferences.slice(0, 4)) {
      content.push({ type: 'text', text: `风格参考「${ref.character}」` });
      content.push({ type: 'image_url', image_url: { url: ref.image, detail: 'low' } });
    }
  }
  return content;
}

function normalizeRecognition(item, i) {
  const raw = Array.isArray(item.bbox)
    ? item.bbox
    : [item.bbox?.x, item.bbox?.y, item.bbox?.w, item.bbox?.h];
  if (!raw || raw.length < 4 || raw.some((n) => !Number.isFinite(Number(n)))) return null;
  let [x, y, w, h] = raw.map(Number);
  x = clamp(x, 0, 999); y = clamp(y, 0, 999);
  w = clamp(w, 3, 1000 - x); h = clamp(h, 3, 1000 - y);
  const character = firstHan(item.character) || firstHan(item.candidates?.[0]) || '？';
  const candidates = [...new Set([character, ...(Array.isArray(item.candidates) ? item.candidates : [])]
    .map(firstHan).filter(Boolean))].slice(0, 4);
  return {
    id: String(item.id || `c${i + 1}`),
    bbox: [x, y, w, h],
    character,
    pinyin: cleanText(item.pinyin, 24),
    confidence: clamp(Number(item.confidence) || 0, 0, 1),
    candidates,
  };
}

function normalizeEvaluation(row) {
  const s = row?.scores || {};
  const structure = score(s.structure);
  const strokes = score(s.strokes);
  const whitespace = score(s.whitespace);
  const style = score(s.style ?? s.caoquanbei_style);
  const calculated = Math.round(structure * 0.3 + strokes * 0.3 + whitespace * 0.2 + style * 0.2);
  const supplied = score(s.total);
  const total = Math.abs(supplied - calculated) <= 4 ? supplied : calculated;
  return {
    character: firstHan(row.recognized_character),
    referenceType: row.reference_type === 'exact' ? 'exact' : 'style_only',
    score: total,
    subs: { structure, strokes, whitespace, style },
    strength: {
      region: cleanRegion(row.strength?.region),
      text: cleanText(row.strength?.text, 100) || '字形基本可辨，已有可继续保留的部分。',
    },
    issue: {
      region: cleanRegion(row.primary_issue?.region),
      text: cleanText(row.primary_issue?.text, 120) || '局部关系还可以更贴近曹全碑的扁方字势。',
      action: cleanText(row.primary_issue?.action, 120) || '放慢一遍，先校准部件比例再写完整字。',
    },
    confidence: clamp(Number(row.confidence) || 0.6, 0, 1),
  };
}

function fallbackEvaluation() {
  return {
    character: '', referenceType: 'style_only', score: null,
    subs: null,
    strength: { region: '整体', text: 'AI 没有返回这一字的评价。' },
    issue: { region: '整体', text: '这一字暂未完成评价。', action: '点开单字后重新评价。' },
    confidence: 0,
  };
}

function cleanRegion(value) {
  const allowed = ['左上', '上', '右上', '左', '中', '右', '左下', '下', '右下', '整体'];
  return allowed.includes(value) ? value : '整体';
}
function firstHan(value) {
  const match = String(value || '').match(/[㐀-鿿豈-﫿]/u);
  return match ? match[0] : '';
}
function cleanText(value, max) { return String(value || '').replace(/[<>]/g, '').trim().slice(0, max); }
function score(value) { return Math.round(clamp(Number(value) || 0, 0, 100)); }
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function round(v) { return Math.round(Number(v || 0) * 100) / 100; }
