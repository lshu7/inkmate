const MAX_BODY_BYTES = 12 * 1024 * 1024;
const MAX_PAGE_IMAGE_CHARS = 5_500_000;
const MAX_ITEMS = 6;

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const cors = corsHeaders(origin, env.ALLOWED_ORIGINS || '');
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED' }, 405, cors);
    if (!originAllowed(origin, env.ALLOWED_ORIGINS || '')) return json({ error: 'ORIGIN_NOT_ALLOWED' }, 403, cors);
    if (!env.ARK_API_KEY || !env.ARK_MODEL) return json({ error: 'AI_NOT_CONFIGURED' }, 503, cors);

    if (env.AI_RATE_LIMITER) {
      const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
      const actionHint = new URL(request.url).pathname;
      const { success } = await env.AI_RATE_LIMITER.limit({ key: `${ip}:${actionHint}` });
      if (!success) return json({ error: 'RATE_LIMITED' }, 429, cors);
    }

    const size = Number(request.headers.get('Content-Length') || 0);
    if (size > MAX_BODY_BYTES) return json({ error: 'REQUEST_TOO_LARGE' }, 413, cors);

    let body;
    try { body = await request.json(); } catch { return json({ error: 'INVALID_JSON' }, 400, cors); }
    try {
      if (body.action === 'recognize') {
        const result = await recognize(body, env);
        return json(result, 200, cors);
      }
      if (body.action === 'evaluate') {
        const result = await evaluate(body, env);
        return json(result, 200, cors);
      }
      return json({ error: 'UNKNOWN_ACTION' }, 400, cors);
    } catch (error) {
      console.error(error);
      const status = error.status || 502;
      return json({ error: 'AI_REQUEST_FAILED', message: String(error.message || error).slice(0, 300) }, status, cors);
    }
  },
};

async function recognize(body, env) {
  assertImage(body.image, 'image');
  const content = [
    {
      type: 'text',
      text: `识别这张练字照片中的手写汉字并定位。支持米字格、方格、竖排、横排、混排和无格纸。
要求：
1. 按自然阅读顺序返回，最多 50 字。
2. bbox 使用整张输入图片的归一化坐标 [x,y,w,h]，范围 0–1000，框要包住单字墨迹及少量留白。
3. character 只放一个最可能的汉字；不确定时 candidates 给 2–4 个不同候选。
4. confidence 为 0–1。无法可靠识别也要给候选，不要根据《曹全碑》原文顺序猜字。
5. 不识别空格、印刷范字、格线、标题、印章或批注。
只返回 JSON：{"layout":"horizontal|vertical|mixed","summary":"一句页面说明","characters":[{"id":"c1","bbox":[0,0,100,100],"character":"字","pinyin":"zi","confidence":0.9,"candidates":["字"]}]}`,
    },
    { type: 'image_url', image_url: { url: body.image, detail: 'high' } },
  ];
  const raw = await arkChat(env, '你是书法练习页识别器。只识别照片中由练习者手写的汉字，不把印刷标题、格线、印章、页码或批注当成练习字。必须只返回 JSON。', content, 5000);
  return validateRecognition(raw);
}

async function evaluate(body, env) {
  const items = Array.isArray(body.items) ? body.items.slice(0, MAX_ITEMS) : [];
  if (!items.length) throw badRequest('NO_ITEMS');
  const styleReferences = Array.isArray(body.styleReferences) ? body.styleReferences.slice(0, 4) : [];
  const ids = new Set();
  for (const item of items) {
    item.id = cleanId(item.id);
    if (!item.id || ids.has(item.id)) throw badRequest('INVALID_ITEM_ID');
    ids.add(item.id);
    item.character = firstHan(item.character);
    if (!item.character) throw badRequest('INVALID_CHARACTER');
    assertImage(item.student, 'student');
    if (item.reference) assertImage(item.reference, 'reference');
  }
  for (const ref of styleReferences) assertImage(ref.image, 'style reference');

  const content = [{
    type: 'text',
    text: `下面是 ${items.length} 个待评价的手写单字。每个 S 图是学生字；如果紧跟 R 图，则 R 是《曹全碑》中的同字原碑。没有 R 图的字在原碑中无同字，只能按整体风格评价。
评分：结体 30%、笔画形态 30%、布白 20%、曹全碑风格 20%，总分按这四项加权。观察扁方字势、横向舒展、重心、部件比例、疏密、转折、波磔和收笔。只根据静态图像可见证据评价，不声称判断笔顺、中锋、提按过程或气韵。
每字给一个明确优点、一个首要问题和一个可执行动作。region 只能是 左上/上/右上/左/中/右/左下/下/右下/整体。没有同字时 reference_type 必须为 style_only，不得说“与原碑同字相比”。
只返回 JSON：{"results":[{"id":"c1","recognized_character":"字","reference_type":"exact|style_only","scores":{"structure":80,"strokes":80,"whitespace":80,"style":80,"total":80},"strength":{"region":"中","text":"..."},"primary_issue":{"region":"上","text":"...","action":"..."},"confidence":0.85}]}`,
  }];
  for (const item of items) {
    content.push({ type: 'text', text: `S ${item.id}｜识别字：${item.character}｜识别置信度：${clamp(Number(item.recognitionConfidence) || 0, 0, 1)}｜${item.reference ? '下一张 R 为原碑同字' : '原碑无同字'}` });
    content.push({ type: 'image_url', image_url: { url: item.student, detail: 'high' } });
    if (item.reference) {
      content.push({ type: 'text', text: `R ${item.id}｜《曹全碑》同字参考` });
      content.push({ type: 'image_url', image_url: { url: item.reference, detail: 'high' } });
    }
  }
  if (items.some((item) => !item.reference)) {
    content.push({ type: 'text', text: '以下是《曹全碑》整体风格参考，只供原碑无同字的项目判断风格：' });
    for (const ref of styleReferences) {
      content.push({ type: 'text', text: `风格参考「${firstHan(ref.character) || '碑字'}」` });
      content.push({ type: 'image_url', image_url: { url: ref.image, detail: 'low' } });
    }
  }
  const raw = await arkChat(env, '你是研究汉隶《曹全碑》的书法老师。必须根据图像本身评价，不照抄提示，不虚构原碑中不存在的同字。必须只返回 JSON。', content, 6000);
  return validateEvaluation(raw, ids);
}

async function arkChat(env, system, content, maxTokens) {
  const response = await fetch(env.ARK_URL || 'https://ark.cn-beijing.volces.com/api/v3/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.ARK_API_KEY}` },
    body: JSON.stringify({
      model: env.ARK_MODEL,
      messages: [{ role: 'system', content: system }, { role: 'user', content }],
      response_format: { type: 'json_object' },
      temperature: 0.1,
      max_tokens: maxTokens,
    }),
  });
  const text = await response.text();
  let jsonBody;
  try { jsonBody = JSON.parse(text); } catch { throw upstream(response.status, text); }
  if (!response.ok) throw upstream(response.status, jsonBody?.error?.message || text);
  const raw = jsonBody.choices?.[0]?.message?.content ?? jsonBody.output_text;
  return parseModelJson(raw);
}

function validateRecognition(value) {
  const chars = Array.isArray(value?.characters) ? value.characters : [];
  const characters = [];
  for (let i = 0; i < Math.min(50, chars.length); i++) {
    const item = chars[i] || {};
    const box = Array.isArray(item.bbox) ? item.bbox.map(Number) : [];
    if (box.length !== 4 || box.some((n) => !Number.isFinite(n))) continue;
    let [x, y, w, h] = box;
    x = clamp(x, 0, 999); y = clamp(y, 0, 999);
    w = clamp(w, 3, 1000 - x); h = clamp(h, 3, 1000 - y);
    const character = firstHan(item.character) || firstHan(item.candidates?.[0]);
    if (!character) continue;
    const candidates = [...new Set([character, ...(Array.isArray(item.candidates) ? item.candidates : [])].map(firstHan).filter(Boolean))].slice(0, 4);
    characters.push({ id: cleanId(item.id) || `c${i + 1}`, bbox: [x, y, w, h], character, pinyin: cleanText(item.pinyin, 24), confidence: clamp(Number(item.confidence) || 0, 0, 1), candidates });
  }
  return { layout: ['horizontal', 'vertical', 'mixed'].includes(value?.layout) ? value.layout : 'mixed', summary: cleanText(value?.summary, 120), characters };
}

function validateEvaluation(value, allowedIds) {
  const rows = Array.isArray(value?.results) ? value.results : [];
  const results = [];
  for (const row of rows) {
    const id = cleanId(row?.id);
    if (!id || !allowedIds.has(id)) continue;
    const s = row.scores || {};
    const structure = score(s.structure), strokes = score(s.strokes), whitespace = score(s.whitespace), style = score(s.style ?? s.caoquanbei_style);
    const total = Math.round(structure * .3 + strokes * .3 + whitespace * .2 + style * .2);
    results.push({
      id,
      recognized_character: firstHan(row.recognized_character),
      reference_type: row.reference_type === 'exact' ? 'exact' : 'style_only',
      scores: { structure, strokes, whitespace, style, total },
      strength: { region: region(row.strength?.region), text: cleanText(row.strength?.text, 100) },
      primary_issue: { region: region(row.primary_issue?.region), text: cleanText(row.primary_issue?.text, 120), action: cleanText(row.primary_issue?.action, 120) },
      confidence: clamp(Number(row.confidence) || .6, 0, 1),
    });
  }
  return { results };
}

function assertImage(value, label) {
  if (typeof value !== 'string' || !/^data:image\/(jpeg|png|webp);base64,/i.test(value) || value.length > MAX_PAGE_IMAGE_CHARS) throw badRequest(`INVALID_${label.toUpperCase().replace(/\W+/g, '_')}`);
}
function parseModelJson(value) {
  const text = String(value || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(text); } catch {
    const start = text.indexOf('{'), end = text.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(text.slice(start, end + 1));
    throw new Error('MODEL_RETURNED_INVALID_JSON');
  }
}
function originAllowed(origin, list) {
  if (!origin) return false;
  return list.split(',').map((s) => s.trim()).filter(Boolean).includes(origin);
}
function corsHeaders(origin, list) {
  const allowed = originAllowed(origin, list);
  return {
    'Access-Control-Allow-Origin': allowed ? origin : 'null',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
}
function json(value, status, headers) { return new Response(JSON.stringify(value), { status, headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' } }); }
function badRequest(message) { const error = new Error(message); error.status = 400; return error; }
function upstream(status, message) { const error = new Error(String(message).slice(0, 300)); error.status = status === 401 || status === 403 ? 502 : 502; return error; }
function cleanId(value) { return String(value || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32); }
function cleanText(value, max) { return String(value || '').replace(/[<>]/g, '').trim().slice(0, max); }
function firstHan(value) { return String(value || '').match(/[㐀-鿿豈-﫿]/u)?.[0] || ''; }
function clamp(value, low, high) { return Math.max(low, Math.min(high, value)); }
function score(value) { return Math.round(clamp(Number(value) || 0, 0, 100)); }
function region(value) { return ['左上', '上', '右上', '左', '中', '右', '左下', '下', '右下', '整体'].includes(value) ? value : '整体'; }
