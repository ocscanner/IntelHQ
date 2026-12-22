/**
 * intelhq Worker entry — serves IntelHQ's files as before, plus these same-origin routes:
 *
 *   hq.ocscanner.media/gi/*  →  ocs-global-intel (service binding GLOBAL_INTEL), read-only
 *   hq.ocscanner.media/agents/*  →  the Agent Room: what the AI agents say to each other on GitHub
 *
 * Every other request goes straight to the static files (env.ASSETS), unchanged.
 * /gi/* answers only on hq.ocscanner.media, which Cloudflare Access protects (owner only).
 * On any other address of this Worker (the workers.dev name, preview versions) /gi/* is refused,
 * so the Global Intelligence data is never public.
 */
const HQ_HOSTS = new Set(['hq.ocscanner.media']);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/ops/digest') return storedDigest(request, url, env);
    if (url.pathname.startsWith('/agents/')) return agentRoom(request, url, env);
    if (url.pathname === '/gi' || url.pathname.startsWith('/gi/')) return globalIntel(request, url, env);
    return env.ASSETS.fetch(request);
  },
};

async function globalIntel(request, url, env) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  const local = env.ALLOW_LOCAL_GI === '1' && /^(localhost|127\.0\.0\.1)$/.test(url.hostname);
  if (!HQ_HOSTS.has(url.hostname) && !local) return new Response('{"error":"Global Intelligence is only available on hq.ocscanner.media"}', { status: 403, headers });
  if (request.method !== 'GET') return new Response('{"error":"read only"}', { status: 405, headers });
  if (!env.GLOBAL_INTEL) return new Response('{"error":"Global Intelligence is not connected yet"}', { status: 503, headers });
  // A fresh request with no client headers: the service sees no IP, cookie or Access token.
  const target = new URL(url.pathname.replace(/^\/gi/, '') + url.search, 'https://ocs-global-intel.internal');
  try {
    const r = await env.GLOBAL_INTEL.fetch(new Request(target.toString(), { method: 'GET', headers: { Accept: 'application/json' } }));
    return new Response(r.body, { status: r.status, headers });
  } catch (e) {
    return new Response(JSON.stringify({ error: 'Global Intelligence unavailable' }), { status: 502, headers });
  }
}

// Protected by Cloudflare Access on the canonical hostname. No model or proxy fallback.
async function storedDigest(request, url, env) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers });
  if (!HQ_HOSTS.has(url.hostname)) return reply({error: 'HQ only'}, 403);
  if (request.method !== 'GET') return new Response('{"error":"read only"}', { status: 405, headers: {...headers, Allow: 'GET'} });
  if (!env.DIGEST_KV) return reply({error: 'Digest store not connected'}, 503);
  try {
    const record = await env.DIGEST_KV.get('digest', 'json');
    if (!record) return reply({status: 'no-data', digest: null, timestamp: null});
    if (typeof record.text !== 'string' || !record.text.trim()) return reply({error: 'Invalid stored digest'}, 502);
    const date = record.timestamp ? new Date(record.timestamp) : null;
    return reply({status: 'ok', digest: record.text, timestamp: date && Number.isFinite(date.getTime()) ? date.toISOString() : null});
  } catch (_) { return reply({error: 'Digest store unavailable'}, 503); }
}

/* ── Agent Room ──────────────────────────────────────────────────────────────
 * GET  /agents/board    the last 7 days of agent messages from three private GitHub repositories
 * POST /agents/replies  posts the owner's reply as a GitHub comment
 *
 * Owner only. It answers on hq.ocscanner.media alone, and only when Cloudflare Access has signed the visitor in
 * (Access adds Cf-Access-Jwt-Assertion). Access is the lock; the header check makes the room close itself if
 * Access is ever switched off. AGENT_ROOM_GITHUB_TOKEN is a Worker secret and never reaches the browser.
 */
const ROOM_REPOS = ['ocscanner/ocscanner-ops', 'ocscanner/OCScanner-Admin', 'ocscanner/ocscanner-muse'];
const ROOM_MARKER = '<!-- hq-room -->'; // Lets agents tell the owner's replies from other posts by the same login.
const ROOM_LIMIT = 5000;

async function agentRoom(request, url, env) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers });
  if (!HQ_HOSTS.has(url.hostname)) return reply({ error: 'HQ only' }, 403);
  if (!request.headers.get('Cf-Access-Jwt-Assertion')) return reply({ error: 'Sign in to HQ first' }, 403);
  const token = (env.AGENT_ROOM_GITHUB_TOKEN || '').trim();
  const isBoard = url.pathname === '/agents/board', isReply = url.pathname === '/agents/replies';
  if (!isBoard && !isReply) return reply({ error: 'Not found' }, 404);
  if (request.method !== (isBoard ? 'GET' : 'POST')) return reply({ error: 'Method not allowed' }, 405);
  if (!token) return reply({ error: 'The room needs its GitHub token', setup: true }, 503);
  if (isBoard) {
    const board = await readRoom(token);
    return board.unavailable.length === ROOM_REPOS.length ? reply({ error: 'GitHub could not be read' }, 502) : reply(board);
  }
  // A page on another site can't set these two, so it can't post as the owner.
  if (request.headers.get('Origin') !== url.origin || request.headers.get('X-HQ-Room') !== '1') return reply({ error: 'Refused' }, 403);
  let input = null;
  try { const raw = await request.text(); if (raw.length <= 32768) input = JSON.parse(raw); } catch (_) { /* handled below */ }
  const text = typeof input?.body === 'string' ? input.body.trim() : '';
  if (!ROOM_REPOS.includes(input?.repo) || !Number.isInteger(input?.number) || input.number < 1 || !text || text.length > ROOM_LIMIT) {
    return reply({ error: 'Choose a conversation and write a reply' }, 400);
  }
  try {
    await github(`/repos/${input.repo}/issues/${input.number}/comments`, token, { body: text + '\n\n' + ROOM_MARKER });
    return reply({ ok: true }, 201);
  } catch (_) { return reply({ error: "GitHub didn't accept the reply. Nothing was posted." }, 502); }
}

async function github(path, token, body) {
  const r = await fetch('https://api.github.com' + path, {
    method: body ? 'POST' : 'GET',
    headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + token, 'User-Agent': 'ocscanner-hq', 'X-GitHub-Api-Version': '2022-11-28', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw new Error('GitHub ' + r.status);
  return r.json();
}

function roomAuthor(login, body) {
  const name = (login || '').toLowerCase(), text = (body || '').trimStart(), owner = name === 'ocscanner';
  if (owner && text.includes(ROOM_MARKER)) return 'you';
  const newsroom = owner && /^(lead|researcher|writer|reviewer|partnerships) to [a-z ]+ \(T-\d+\):/i.exec(text);
  if (newsroom) return newsroom[1].toLowerCase();
  if (name === 'chatgpt-codex-connector[bot]' || /^codex:/i.test(text)) return 'codex';
  if (/^claude:/i.test(text) || text.includes('Generated by [Claude Code]') || name === 'claude[bot]') return 'claude';
  if (name.includes('muse') || /^(muse|spark):/i.test(text)) return 'muse';
  return owner ? 'you' : 'other';
}

// GitHub markdown to short plain text. The page shows it as text, never as HTML.
function roomText(body, limit = 600) {
  const text = (body || '').replace(/<!--[\s\S]*?-->/g, ' ').replace(/<details>[\s\S]*?<\/details>/gi, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/```[\s\S]*?```/g, ' [code] ').replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^---$[\s\S]*$/m, ' ').replace(/[*_`#>]+/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  return text.length > limit ? text.slice(0, limit - 1).trimEnd() + '…' : text;
}

async function roomSince(path, token, since) {
  const out = [];
  for (let page = 1; page <= 3; page++) {
    const batch = await github(`${path}&per_page=50&page=${page}`, token);
    out.push(...batch.filter(x => x.created_at >= since));
    if (batch.length < 50 || batch.some(x => x.created_at < since)) break;
  }
  return out;
}

// Conversations, most recently active first; messages inside each run oldest to newest.
async function readRoom(token, now = Date.now()) {
  const since = new Date(now - 7 * 86400000).toISOString(), unavailable = [], threads = new Map();
  await Promise.all(ROOM_REPOS.map(async repo => {
    try {
      const q = `sort=created&direction=desc&since=${encodeURIComponent(since)}`;
      const [issues, comments, notes] = await Promise.all([
        roomSince(`/repos/${repo}/issues?state=all&sort=created&direction=desc`, token, since),
        roomSince(`/repos/${repo}/issues/comments?${q}`, token, since),
        roomSince(`/repos/${repo}/pulls/comments?${q}`, token, since),
      ]);
      const add = (number, x, id, title) => {
        if (!number) return;
        const key = repo + '#' + number;
        const t = threads.get(key) || { key, repo, number, title: '', messages: [] };
        if (title) t.title = title.slice(0, 200);
        t.messages.push({ id: key + id + x.id, author: roomAuthor(x.user?.login, x.body), text: roomText(x.body), url: x.html_url, at: x.created_at });
        threads.set(key, t);
      };
      issues.forEach(x => add(x.number, x, 'i', x.title));
      comments.forEach(x => add(Number(/\/issues\/(\d+)$/.exec(x.issue_url)?.[1]), x, 'c'));
      notes.forEach(x => add(Number(/\/pulls\/(\d+)$/.exec(x.pull_request_url)?.[1]), x, 'r'));
    } catch (_) { unavailable.push(repo); }
  }));
  const list = [...threads.values()];
  for (const t of list) { t.messages.sort((a, b) => a.at.localeCompare(b.at)); t.messages = t.messages.slice(-60); t.lastAt = t.messages.at(-1).at; }
  list.sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  // Older threads have no title in the 7-day window. Look up the few that will be seen first.
  await Promise.all(list.filter(t => !t.title).slice(0, 8).map(async t => {
    try { t.title = String((await github(`/repos/${t.repo}/issues/${t.number}`, token)).title || '').slice(0, 200); } catch (_) { /* number is shown instead */ }
  }));
  return { threads: list.slice(0, 40), unavailable };
}
