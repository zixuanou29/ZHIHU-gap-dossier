// Cloudflare Pages Function：/api/* 全部由这里处理
// 运行环境是 Workers（无 Node 模块），用 fetch 调用外部接口

const ZHIHU_BASE = 'https://developer.zhihu.com/api/v1/content';

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers
    }
  });

async function zhihu(path, params, secret) {
  const u = new URL(ZHIHU_BASE + path);
  Object.entries(params).forEach(([k, v]) => u.searchParams.set(k, v));
  const r = await fetch(u.toString(), {
    headers: {
      Authorization: 'Bearer ' + secret,
      'X-Request-Timestamp': String(Math.floor(Date.now() / 1000))
    }
  });
  const text = await r.text();
  try { return JSON.parse(text); } catch (e) { return { parseError: true, raw: text.slice(0, 200) }; }
}

function unwrap(payload) {
  // 知乎接口：{ Code, Message, Data: { Items } }
  if (payload && payload.Data && Array.isArray(payload.Data.Items)) return payload.Data.Items;
  if (payload && Array.isArray(payload.Items)) return payload.Items;
  return [];
}

function mapSearchItems(items) {
  return items.map((it) => ({
    title: it.Title || it.title || '',
    text: it.Summary || it.summary || '',
    url: it.Url || it.url || '',
    badge: it.AuthorBadgeText || '',
    votes: typeof it.VoteUpCount === 'number' ? it.VoteUpCount : (it.VoteUpCount ?? null)
  })).filter((x) => x.url);
}

function mapAnswerItems(items) {
  return items.map((it) => ({
    url: it.Url || it.url || '',
    summary: it.Summary || it.summary || ''
  })).filter((x) => x.url && x.summary);
}

async function callDeepSeek(env, system, user, maxTokens) {
  const r = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + env.DEEPSEEK_KEY,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: env.DEEPSEEK_MODEL || 'deepseek-flash',
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user }
      ],
      temperature: 0,
      max_tokens: maxTokens,
      stream: false
    })
  });
  const j = await r.json();
  return j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
}

const PROMPT_SHORT = [
  '你是「缺口档案」诊断报告的写作助手。给你一段用户粘贴的中文内容，以及规则层算出的五维分数和缺口清单。',
  '任务：写两句话。',
  '1. head 不超过 40 汉字，以内容主题开头，说明它写了什么、可信到什么程度。',
  '2. detail 不超过 40 汉字，只点名缺的变量。',
  '禁止新增数字、研究、机构；禁止元描述；禁止感叹号与营销词；禁止出现 AI、模型、算法。',
  '只输出一行 JSON：{"head":"...","detail":"..."}'
].join('\n');

const PROMPT_FULL = [
  '你是「缺口档案」的五维诊断器。按五个维度打分并给出完整诊断 JSON。',
  '五个维度固定：可信度、证据厚度、可验证性、视角位置、全面性，每维 0–10 整数，每维恰好 3 条检查项。',
  '输出结构：{"head":"…","detail":"…","verdict":"…","dims":[{"name":"可信度","score":0,"checks":[{"t":"…","hit":true,"ref":"…"}]}],"blindspots":[{"v":"…","now":"…","how":"…"}],"skeleton":[{"t":"…","d":"…","miss":false}]}',
  'head ≤40 汉字；detail ≤40 汉字；blindspots 恰好 2 条；skeleton 恰好 6 条。',
  '禁止新增事实、禁止元描述、禁止感叹号与营销词、禁止出现 AI/模型/算法。只输出一行 JSON。'
].join('\n');

function extractJson(text) {
  if (!text) return null;
  const m = text.match(/\{[\s\S]*\}/);
  try { return JSON.parse(m ? m[0] : text); } catch (e) { return null; }
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const p = url.pathname;
  const origin = url.origin;

  if (p === '/api/health') {
    return json({
      live: !!env.ZHIHU_SECRET,
      llm: !!env.DEEPSEEK_KEY,
      oauth: !!(env.ZHIHU_APP_ID && env.ZHIHU_APP_KEY)
    });
  }

  if (p === '/api/search') {
    if (!env.ZHIHU_SECRET) return json({ live: false, items: [], reason: 'no-secret' });
    const q = (url.searchParams.get('q') || '').trim();
    if (!q) return json({ live: true, items: [] });
    const raw = await zhihu('/zhihu_search', { Query: q, Count: url.searchParams.get('count') || 10 }, env.ZHIHU_SECRET);
    if (raw && raw.Code && raw.Code !== 0) return json({ live: true, items: [], code: raw.Code, message: raw.Message }, 200);
    return json({ live: true, items: mapSearchItems(unwrap(raw)) });
  }

  if (p === '/api/answers') {
    if (!env.ZHIHU_SECRET) return json({ live: false, items: [], reason: 'no-secret' });
    const questionUrl = url.searchParams.get('url') || '';
    if (!questionUrl) return json({ live: true, items: [] });
    const raw = await zhihu('/question_answers', {
      QuestionUrl: questionUrl,
      Offset: url.searchParams.get('offset') || 0,
      Limit: url.searchParams.get('limit') || 20
    }, env.ZHIHU_SECRET);
    if (raw && raw.Code && raw.Code !== 0) return json({ live: true, items: [], code: raw.Code }, 200);
    return json({ live: true, items: mapAnswerItems(unwrap(raw)) });
  }

  if (p === '/api/llm' && request.method === 'POST') {
    if (!env.DEEPSEEK_KEY) return json({ ok: false, reason: 'no-key' });
    const body = await request.json().catch(() => null);
    if (!body) return json({ ok: false, reason: 'bad-json' }, 400);
    const txt = await callDeepSeek(env, PROMPT_SHORT, JSON.stringify(body), 800);
    const obj = extractJson(txt);
    if (!obj || !obj.head || !obj.detail) return json({ ok: false, reason: 'shape' }, 502);
    return json({ ok: true, head: obj.head, detail: obj.detail });
  }

  if (p === '/api/llm-full' && request.method === 'POST') {
    if (!env.DEEPSEEK_KEY) return json({ ok: false, reason: 'no-key' });
    const body = await request.json().catch(() => null);
    if (!body) return json({ ok: false, reason: 'bad-json' }, 400);
    const txt = await callDeepSeek(env, PROMPT_FULL, JSON.stringify(body), 4000);
    const obj = extractJson(txt);
    if (!obj || !Array.isArray(obj.dims)) return json({ ok: false, reason: 'shape' }, 502);
    return json({
      ok: true,
      head: obj.head || '',
      detail: obj.detail || '',
      verdict: obj.verdict || '',
      dims: obj.dims,
      blindspots: obj.blindspots || [],
      skeleton: obj.skeleton || []
    });
  }

  if (p === '/api/oauth/status') {
    const cookie = request.headers.get('Cookie') || '';
    const loggedIn = /(?:^|;\s*)zh_token=/.test(cookie);
    return json({ loggedIn });
  }

  if (p === '/api/oauth/start') {
    if (!env.ZHIHU_APP_ID || !env.ZHIHU_APP_KEY) return json({ configured: false });
    const redirect = (env.PUBLIC_BASE || origin) + '/api/oauth/callback';
    const authorize = 'https://openapi.zhihu.com/authorize' +
      '?redirect_uri=' + encodeURIComponent(redirect) +
      '&app_id=' + encodeURIComponent(env.ZHIHU_APP_ID) +
      '&response_type=code';
    return json({ configured: true, url: authorize, redirect });
  }

  if (p === '/api/oauth/callback') {
    const code = url.searchParams.get('authorization_code') || url.searchParams.get('code');
    const back = '/?';
    if (!code) return Response.redirect(origin + back + 'login=denied', 302);

    const redirect = (env.PUBLIC_BASE || origin) + '/api/oauth/callback';
    const form = new URLSearchParams({
      app_id: env.ZHIHU_APP_ID,
      app_key: env.ZHIHU_APP_KEY,
      grant_type: 'authorization_code',
      redirect_uri: redirect,
      code
    });
    const r = await fetch('https://openapi.zhihu.com/access_token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString()
    });
    const j = await r.json().catch(() => null);
    if (j && j.access_token) {
      return new Response(null, {
        status: 302,
        headers: {
          Location: origin + back + 'login=ok',
          'Set-Cookie': 'zh_token=' + j.access_token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + (j.expires_in || 3600)
        }
      });
    }
    return Response.redirect(origin + back + 'login=fail', 302);
  }

  return json({ ok: false, error: 'not found' }, 404);
}
