/**
 * 个人研究所 · 本地代理
 * 作用：把知乎开放接口的鉴权与请求放在服务端，浏览器只调本地 /api/*。
 * 依赖：无（只用 Node 内置模块）。
 *
 * 运行：
 *   set ZHIHU_SECRET=你的AccessSecret      （PowerShell: $env:ZHIHU_SECRET="..."）
 *   node server.js
 *   浏览器打开 http://127.0.0.1:5173
 *
 * 没有 secret 时 /api/health 返回 live:false，前端自动退回离线样本。
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 5173;
const SECRET = process.env.ZHIHU_SECRET || '';
const DS_KEY = process.env.DEEPSEEK_KEY || '';
const DS_MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
const APP_ID = process.env.ZHIHU_APP_ID || '';
const APP_KEY = process.env.ZHIHU_APP_KEY || '';
const PUBLIC_BASE = process.env.PUBLIC_BASE || ('http://127.0.0.1:' + PORT);
const BASE = 'https://developer.zhihu.com';
const ROOT = __dirname;

function api(pathname, query) {
  return new Promise((resolve) => {
    const u = new URL(BASE + pathname);
    Object.keys(query || {}).forEach((k) => u.searchParams.set(k, query[k]));
    const ts = Math.floor(Date.now() / 1000);
    const req = httpsRequest(u, {
      headers: {
        Authorization: 'Bearer ' + SECRET,
        'X-Request-Timestamp': String(ts),
        'Content-Type': 'application/json',
      },
    });
    req.then(resolve).catch((e) => resolve({ ok: false, code: -1, msg: String(e) }));
  });
}

function httpsRequest(u, opts) {
  const https = require('https');
  return new Promise((resolve, reject) => {
    const r = https.request(u, { method: 'GET', headers: (opts && opts.headers) || {} }, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (buf += c));
      res.on('end', () => {
        try {
          const j = JSON.parse(buf);
          resolve({ ok: res.statusCode < 400, status: res.statusCode, data: j });
        } catch (e) {
          resolve({ ok: false, status: res.statusCode, data: buf.slice(0, 400) });
        }
      });
    });
    r.on('error', reject);
    r.setTimeout(12000, () => r.destroy(new Error('timeout')));
    r.end();
  });
}

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(body);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

const LLM_SYSTEM = [
  '你是「个人研究所」诊断报告的写作助手。给你一段用户粘贴的中文内容摘要，以及规则层算出的五维分数和缺口清单。',
  '任务：写两句话，总结这段内容，并点出它缺什么。',
  '',
  '必须遵守：',
  '1. 只使用输入里已有的事实，不新增数字、研究、机构、人名、年份。',
  '2. head：不超过 40 汉字。以内容本身开头（例如"这条回答用三次亲身经历说明……"），必须体现内容主题；可带一句可靠度判断。',
  '3. detail：不超过 40 汉字。只点名缺的变量，例如"剂量、适用人群与长期安全都没展开"。',
  '4. 禁止说"五项维度""评分如下""字段""数据无法辨识"这类元描述。',
  '5. 禁止感叹号、营销词、评价作者品格；禁止出现 AI、模型、算法。',
  '6. 只输出一行 JSON：{"head":"...","detail":"..."}'
].join('\n');

function callDeepSeek(payload) {
  return new Promise((resolve) => {
    const https = require('https');
    const body = JSON.stringify({
      model: DS_MODEL,
      messages: [
        { role: 'system', content: LLM_SYSTEM },
        { role: 'user', content: JSON.stringify(payload) }
      ],
      temperature: 0,
      max_tokens: 800,
      stream: false
    });
    const req = https.request('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + DS_KEY,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body)
      }
    }, (r) => {
      let buf = '';
      r.setEncoding('utf8');
      r.on('data', (c) => (buf += c));
      r.on('end', () => {
        try {
          const j = JSON.parse(buf);
          const txt = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
          if (!txt) return resolve({ ok: false, reason: 'empty' });
          const m = txt.match(/\{[\s\S]*\}/);
          const obj = JSON.parse(m ? m[0] : txt);
          if (!obj.head || !obj.detail) return resolve({ ok: false, reason: 'shape' });
          if (String(obj.head).length > 60 || String(obj.detail).length > 60) return resolve({ ok: false, reason: 'long' });
          resolve({ ok: true, head: String(obj.head).trim(), detail: String(obj.detail).trim() });
        } catch (e) { resolve({ ok: false, reason: 'parse' }); }
      });
    });
    req.on('error', () => resolve({ ok: false, reason: 'net' }));
    req.setTimeout(12000, () => { req.destroy(); resolve({ ok: false, reason: 'timeout' }); });
    req.write(body);
    req.end();
  });
}

const LLM_FULL_SYSTEM = [
  '你是「个人研究所」的五维诊断器，输出一份完整的诊断 JSON。',
  '输入：一段用户粘贴的中文内容摘录。',
  '',
  '输出的 JSON 结构（字段名与类型必须完全一致）：',
  '{',
  '  "head": "不超过40汉字，以内容主题开头，说明它写了什么、可信到什么程度",',
  '  "detail": "不超过40汉字，只点缺口",',
  '  "verdict": "不超过50汉字，用报告口吻说这条内容哪一维最弱",',
  '  "dims": [',
  '    {"name":"可信度","score":0,"checks":[{"t":"检查项名","hit":true,"ref":"依据或未提"}]},',
  '    {"name":"证据厚度","score":0,"checks":[...]},',
  '    {"name":"可验证性","score":0,"checks":[...]},',
  '    {"name":"视角位置","score":0,"checks":[...]},',
  '    {"name":"全面性","score":0,"checks":[...]}',
  '  ],',
  '  "blindspots": [{"v":"变量名","now":"现状","how":"怎么补"},{"v":"...","now":"...","how":"..."}],',
  '  "skeleton": [{"t":"步骤名","d":"说明","miss":false}]',
  '}',
  '',
  '硬性规则：',
  '1. 五个维度名称必须就是上面五个，顺序不变；每维恰好 3 条检查项。',
  '2. score 为 0–10 的整数，只能依据文本本身：有出处与数字→高；纯个人叙述→可信度与证据厚度低；一味单向→视角位置低；只讲一面→全面性低。',
  '3. checks 的 t 不超过 14 汉字，ref 不超过 18 汉字，只能来自文本或写"未提"。',
  '4. blindspots 恰好 2 条，skeleton 恰好 6 条。',
  '5. 禁止新增数字、研究、机构、人名、年份；禁止元描述（不要写"五项维度""评分如下"）；禁止感叹号、营销词、评价作者品格；禁止出现 AI、模型、算法。',
  '6. 只输出一行 JSON，不要代码块、不要解释。'
].join('\n');

function callDeepSeekFull(payload) {
  return new Promise((resolve) => {
    const https = require('https');
    const body = JSON.stringify({
      model: DS_MODEL,
      messages: [
        { role: 'system', content: LLM_FULL_SYSTEM },
        { role: 'user', content: JSON.stringify(payload) }
      ],
      temperature: 0,
      max_tokens: 4000,
      stream: false
    });
    const req = https.request('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + DS_KEY,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body)
      }
    }, (r) => {
      let buf = '';
      r.setEncoding('utf8');
      r.on('data', (c) => (buf += c));
      r.on('end', () => {
        try {
          const j = JSON.parse(buf);
          const txt = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
          if (!txt) return resolve({ ok: false, reason: 'empty' });
          const m = txt.match(/\{[\s\S]*\}/);
          const obj = JSON.parse(m ? m[0] : txt);
          if (!obj.head || !obj.detail || !Array.isArray(obj.dims)) return resolve({ ok: false, reason: 'shape' });
          resolve({ ok: true, head: String(obj.head).trim(), detail: String(obj.detail).trim(),
                    verdict: obj.verdict ? String(obj.verdict).trim() : '',
                    dims: obj.dims, blindspots: obj.blindspots || [], skeleton: obj.skeleton || [] });
        } catch (e) { resolve({ ok: false, reason: 'parse' }); }
      });
    });
    req.on('error', () => resolve({ ok: false, reason: 'net' }));
    req.setTimeout(40000, () => { req.destroy(); resolve({ ok: false, reason: 'timeout' }); });
    req.write(body);
    req.end();
  });
}

process.on('unhandledRejection', (err) => { console.error('[server] async error:', err && err.message); });
process.on('uncaughtException', (err) => { console.error('[server] fatal:', err && err.message); });

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  const u = new URL(req.url, 'http://localhost');
  const p = u.pathname;

  /* 知乎 OAuth：未配置 AppID/Key 时返回 configured:false，前端提示后可用访客继续 */
  /* 知乎 OAuth 2.0（授权码模式）
     · 授权页：https://openapi.zhihu.com/authorize
     · 换 token：https://openapi.zhihu.com/access_token
     · 回调参数实测为 authorization_code，同时兼容 code
     · app_key 只在服务端使用，不进前端、不进仓库 */
  if (p === '/api/oauth/start') {
    if (!APP_ID || !APP_KEY) return json(res, 200, { configured: false });
    const redirect = PUBLIC_BASE + '/api/oauth/callback';
    const url = 'https://openapi.zhihu.com/authorize' +
                '?redirect_uri=' + encodeURIComponent(redirect) +
                '&app_id=' + encodeURIComponent(APP_ID) +
                '&response_type=code';
    return json(res, 200, { configured: true, url: url, redirect: redirect });
  }

  if (p === '/api/oauth/callback') {
    const code = u.searchParams.get('authorization_code') || u.searchParams.get('code');
    const back = '/shell/index.html';
    if (!code) { res.writeHead(302, { Location: back + '?login=denied' }); return res.end(); }

    const redirect = PUBLIC_BASE + '/api/oauth/callback';
    const form = new URLSearchParams({
      app_id: APP_ID,
      app_key: APP_KEY,
      grant_type: 'authorization_code',
      redirect_uri: redirect,
      code: code
    }).toString();

    const r = await new Promise((resolve) => {
      const https = require('https');
      const req2 = https.request('https://openapi.zhihu.com/access_token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(form)
        }
      }, (rr) => {
        let b = ''; rr.setEncoding('utf8');
        rr.on('data', (c) => (b += c));
        rr.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { resolve({ error: 'parse', raw: b.slice(0, 200) }); } });
      });
      req2.on('error', (e) => resolve({ error: 'net', message: e.message }));
      req2.setTimeout(15000, () => { req2.destroy(); resolve({ error: 'timeout' }); });
      req2.write(form); req2.end();
    });

    if (r && r.access_token) {
      res.writeHead(302, {
        Location: back + '?login=ok',
        'Set-Cookie': 'zh_token=' + r.access_token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + (r.expires_in || 3600)
      });
      return res.end();
    }
    console.error('[oauth] token exchange failed:', JSON.stringify(r).slice(0, 300));
    res.writeHead(302, { Location: back + '?login=fail' });
    return res.end();
  }

  if (p === '/api/health') {
    return json(res, 200, { live: !!SECRET, base: BASE, llm: !!DS_KEY, model: DS_MODEL, oauth: !!(APP_ID && APP_KEY) });
  }

  if (p === '/api/llm-full' && req.method === 'POST') {
    if (!DS_KEY) return json(res, 200, { ok: false, reason: 'no-key' });
    let raw = '';
    let tooBig = false;
    req.on('data', (c) => {
      if (tooBig) return;
      raw += c;
      if (raw.length > 30000) { tooBig = true; json(res, 413, { ok: false, reason: 'too-big' }); req.destroy(); }
    });
    req.on('end', async () => {
      let payload;
      try { payload = JSON.parse(raw); } catch (e) { return json(res, 400, { ok: false }); }
      const out = await callDeepSeekFull(payload);
      json(res, out.ok ? 200 : 502, out);
    });
    return;
  }

  if (p === '/api/llm' && req.method === 'POST') {
    if (!DS_KEY) return json(res, 200, { live: false, reason: 'no-key' });
    let raw = '';
    let tooBig = false;
    req.on('data', (c) => {
      if (tooBig) return;
      raw += c;
      if (raw.length > 20000) { tooBig = true; json(res, 413, { ok: false, reason: 'too-big' }); req.destroy(); }
    });
    req.on('end', async () => {
      let payload;
      try { payload = JSON.parse(raw); } catch (e) { return json(res, 400, { ok: false, reason: 'bad-json' }); }
      const out = await callDeepSeek(payload);
      json(res, out.ok ? 200 : 502, out);
    });
    return;
  }

  if (p === '/api/search') {
    if (!SECRET) return json(res, 200, { live: false, items: [], reason: 'no-secret' });
    const q = u.searchParams.get('q') || '';
    const n = Math.min(10, Number(u.searchParams.get('n') || 10));
    const r = await api('/api/v1/content/zhihu_search', { Query: q, Count: n });
    if (!r.ok) return json(res, 502, { live: true, error: r.status, raw: r.data });
    if (r.data && r.data.Code && r.data.Code !== 0) return json(res, 502, { live: true, code: r.data.Code, message: r.data.Message });
    if (r.data && r.data.Code && r.data.Code !== 0) return json(res, 502, { live: true, code: r.data.Code, message: r.data.Message });
    const raw = (r.data && r.data.Data) ? r.data.Data : (r.data || {});
    const items = (raw.Items || raw.items || []).map((it) => ({
      title: it.Title || it.title || '',
      url: it.Url || it.url || '',
      type: it.ContentType || it.ContentTypeDesc || '',
      text: it.ContentText || it.Summary || '',
      votes: it.VoteUpCount != null ? it.VoteUpCount : null,
      comments: it.CommentCount != null ? it.CommentCount : null,
      author: it.AuthorName || '',
      badge: it.AuthorBadgeText || '',
      avatar: it.AuthorBadge || '',
      authority: it.AuthorityLevel != null ? it.AuthorityLevel : null,
    }));
    return json(res, 200, { live: true, items: items });
  }

  if (p === '/api/answers') {
    if (!SECRET) return json(res, 200, { live: false, items: [], reason: 'no-secret' });
    const questionUrl = u.searchParams.get('url') || '';
    const offset = Number(u.searchParams.get('offset') || 0);
    const limit = Math.min(50, Number(u.searchParams.get('limit') || 20));
    const r = await api('/api/v1/content/question_answers', { QuestionUrl: questionUrl, Offset: offset, Limit: limit });
    if (!r.ok) return json(res, 502, { live: true, error: r.status, raw: r.data });
    if (r.data && r.data.Code && r.data.Code !== 0) return json(res, 502, { live: true, code: r.data.Code, message: r.data.Message });
    if (r.data && r.data.Code && r.data.Code !== 0) return json(res, 502, { live: true, code: r.data.Code, message: r.data.Message });
    const raw = (r.data && r.data.Data) ? r.data.Data : (r.data || {});
    const items = (raw.Items || raw.items || []).map((it) => ({
      url: it.Url || it.url || '',
      summary: it.Summary || it.summary || '',
    }));
    return json(res, 200, { live: true, items: items, paging: raw.Paging || null });
  }

  // 静态文件
  let file;
  try {
    file = decodeURIComponent(p === '/' ? '/shell/index.html' : p);
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('bad request');
  }
  const full = path.join(ROOT, file.replace(/^\/+/, ''));
  const rel = path.relative(ROOT, full);
  if (rel.startsWith('..') || path.isAbsolute(rel)) { res.writeHead(403); return res.end('forbidden'); }
  fs.readFile(full, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
    res.end(buf);
  });
});

server.on('error', (e) => {
  if (e && e.code === 'EADDRINUSE') {
    console.error('[server] 端口 ' + PORT + ' 已被占用：可能已有一个服务在运行。');
    process.exit(1);
  }
  console.error('[server] ' + e.message);
  process.exit(1);
});

server.listen(PORT, () => {
  console.log('[server] http://127.0.0.1:' + PORT);
  console.log('[server] mode: ' + (SECRET ? 'LIVE (知乎接口已接通)' : 'OFFLINE (未设置 ZHIHU_SECRET，使用本地样本)'));
});
