/**
 * intelhq Worker entry — serves IntelHQ's files as before, plus these same-origin routes:
 *
 *   hq.ocscanner.media/gi/*  →  ocs-global-intel (service binding GLOBAL_INTEL), read-only
 *   hq.ocscanner.media/agents/*  →  the Agent Room: what the AI agents say to each other on GitHub
 *   hq.ocscanner.media/business/sync  →  Income, analytics, brand deals and Newsroom (D1 database HQ_DB), owner only
 *   hq.ocscanner.media/site/*  →  the website desk: Command Center's publishing API (service binding COMMAND_CENTER), owner only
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
    if (url.pathname.startsWith('/business/')) return business(request, url, env);
    if (url.pathname.startsWith('/site/')) return websiteDesk(request, url, env);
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
 * POST /agents/ask      starts a new conversation with Claude or Codex in ocscanner-ops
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
  const isBoard = url.pathname === '/agents/board', isAsk = url.pathname === '/agents/ask', isReply = url.pathname === '/agents/replies';
  if (!isBoard && !isReply && !isAsk) return reply({ error: 'Not found' }, 404);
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
  if (isAsk) {
    if (!['claude', 'codex'].includes(input?.to) || !text || text.length > ROOM_LIMIT) return reply({ error: 'Pick Claude or Codex and write a message' }, 400);
    const name = input.to === 'claude' ? 'Claude' : 'Codex', first = text.split('\n')[0].replace(/@/g, '');
    try {
      const issue = await github(`/repos/${ROOM_REPOS[0]}/issues`, token, { title: `For ${name}: ${first.length > 70 ? first.slice(0, 69) + '…' : first}`, body: `Started from the Agent Room.\n\n${ROOM_MARKER}` });
      // The agents answer comments, not new issues, so the message itself goes in as a comment.
      try { await github(`/repos/${ROOM_REPOS[0]}/issues/${issue.number}/comments`, token, { body: `@${input.to} ${text}\n\n${ROOM_MARKER}` }); }
      catch (_) { return reply({ error: `The conversation opened as #${issue.number}, but the message didn't post. Reply there to send it.` }, 502); }
      return reply({ ok: true, number: issue.number }, 201);
    } catch (_) { return reply({ error: "GitHub didn't accept the message. Nothing was posted." }, 502); }
  }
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

// An @claude answer from the Claude GitHub Action opens with a status line ("**Claude finished …** —— [View job]")
// and a --- rule, then Claude's reply. Keep only the reply, so it shows as Claude's and isn't cut at the rule.
function actionAnswer(login, body) {
  const text = body || '';
  if ((login || '').toLowerCase() !== 'github-actions[bot]' || !/^\s*\*\*Claude (finished|is working|encountered)/.test(text)) return text;
  const rest = text.replace(/^[\s\S]*?\n---[ \t]*\n/, '');
  return rest === text ? text : (/^\s*claude:/i.test(rest) ? rest : 'Claude: ' + rest.trimStart());
}

function roomAuthor(login, body) {
  const name = (login || '').toLowerCase(), text = (body || '').trimStart(), owner = name === 'ocscanner';
  if (owner && text.includes(ROOM_MARKER)) return 'you';
  const newsroom = owner && /^(lead|researcher|writer|reviewer|partnerships|scout|digest|codex|muse) to [a-z ]+ \(T-\d+\):/i.exec(text);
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
  const since = new Date(now - 7 * 86400000).toISOString(), unavailable = [], threads = new Map(), closed = new Set(), waiting = [];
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
        const body = actionAnswer(x.user?.login, x.body);
        t.messages.push({ id: key + id + x.id, author: roomAuthor(x.user?.login, body), text: roomText(body), url: x.html_url, at: x.created_at });
        threads.set(key, t);
      };
      const open = await github(`/repos/${repo}/issues?state=open&per_page=100`, token); // Includes pull requests.
      const openNumbers = new Set(open.map(x => x.number));
      const labeled = open.filter(x => (x.labels || []).some(l => l.name === 'needs:christian'));
      const ready = open.filter(x => x.pull_request && x.draft === false);
      labeled.forEach(x => waiting.push({ kind: 'task', repo, number: x.number, text: x.title, url: x.html_url, at: x.updated_at }));
      ready.forEach(x => labeled.includes(x) || waiting.push({ kind: 'merge', repo, number: x.number, text: x.title, url: x.html_url, at: x.updated_at }));
      issues.forEach(x => add(x.number, x, 'i', x.title));
      [...comments, ...notes].forEach(x => { const n = Number(/\/(?:issues|pulls)\/(\d+)$/.exec(x.issue_url || x.pull_request_url)?.[1]); if (n && !openNumbers.has(n)) closed.add(repo + '#' + n); });
      issues.forEach(x => { if (x.state === 'closed') closed.add(repo + '#' + x.number); });
      comments.forEach(x => add(Number(/\/issues\/(\d+)$/.exec(x.issue_url)?.[1]), x, 'c'));
      notes.forEach(x => add(Number(/\/pulls\/(\d+)$/.exec(x.pull_request_url)?.[1]), x, 'r'));
    } catch (_) { unavailable.push(repo); }
  }));
  const list = [...threads.values()];
  for (const t of list) {
    t.messages.sort((a, b) => a.at.localeCompare(b.at));
    if (!closed.has(t.key)) waiting.push(...asksFor(t));
  }
  for (const t of list) { t.messages = t.messages.slice(-60); t.lastAt = t.messages.at(-1).at; }
  list.sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  // Older threads have no title in the 7-day window. Look up the few that will be seen first.
  await Promise.all(list.filter(t => !t.title).slice(0, 8).map(async t => {
    try { t.title = String((await github(`/repos/${t.repo}/issues/${t.number}`, token)).title || '').slice(0, 200); } catch (_) { /* number is shown instead */ }
  }));
  waiting.sort((a, b) => b.at.localeCompare(a.at));
  return { threads: list.slice(0, 40), waiting: waiting.slice(0, 30), unavailable };
}

// The newsroom's latest message to the owner on each task, until he answers with that task's number.
function asksFor(thread) {
  const asks = new Map();
  for (const m of thread.messages) {
    if (m.author === 'you') { for (const id of m.text.match(/T-\d+/g) || []) asks.delete(id); continue; }
    const p = /^\w+ to Christian \((T-\d+)\):\s*([\s\S]*)$/.exec(m.text);
    if (p) asks.set(p[1], { kind: 'newsroom', repo: thread.repo, number: thread.number, task: p[1], text: p[2], url: m.url, at: m.at });
  }
  return [...asks.values()];
}

/* ── Business data ───────────────────────────────────────────────────────────
 * GET  /business/sync?since=<rev>   records changed after <rev>
 * POST /business/sync               { cursor, changes: [{ kind, id, data }] }, data null = delete
 *
 * Income, analytics and sponsor terms, so the check is stricter than the other routes: the Access token's
 * signature, issuer and expiry are verified here, not just its presence. Set HQ_ACCESS_AUD (the Access
 * application's audience tag) to also pin it to the HQ application.
 * A change is applied only if the sender had already seen that record's latest version (rev <= cursor);
 * otherwise it is left out of `applied` and the page merges and tries again. See income/hq-sync.js.
 */
const ACCESS_TEAM = 'https://ocscanner-media.cloudflareaccess.com';
const BUSINESS_KINDS = new Set(['income', 'income_batch', 'income_meta', 'x_day', 'x_meta', 'growth', 'deal', 'deal_post', 'nr_story', 'nr_task', 'nr_briefing', 'nr_log', 'nr_review']);
const BUSINESS_PAGE = 1000, BUSINESS_MAX_CHANGES = 200, BUSINESS_MAX_BODY = 1500000, BUSINESS_MAX_RECORD = 300000;
let accessKeys = { at: 0, keys: [] };

async function accessKey(kid) {
  const find = () => accessKeys.keys.find(k => k.kid === kid);
  if (Date.now() - accessKeys.at > 3600000 || (!find() && Date.now() - accessKeys.at > 60000)) {
    const r = await fetch(`${ACCESS_TEAM}/cdn-cgi/access/certs`);
    if (!r.ok) throw new Error('certs ' + r.status);
    accessKeys = { at: Date.now(), keys: (await r.json()).keys || [] };
  }
  return find();
}

export async function signedIn(request, env) {
  try {
    const parts = (request.headers.get('Cf-Access-Jwt-Assertion') || '').split('.');
    if (parts.length !== 3) return false;
    const bytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    const json = s => JSON.parse(new TextDecoder().decode(bytes(s)));
    const head = json(parts[0]), claims = json(parts[1]);
    if (head.alg !== 'RS256' || claims.iss !== ACCESS_TEAM || !(claims.exp > Date.now() / 1000)) return false;
    if (env.HQ_ACCESS_AUD && ![].concat(claims.aud).includes(env.HQ_ACCESS_AUD)) return false;
    const jwk = await accessKey(head.kid);
    if (!jwk) return false;
    const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    return await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, bytes(parts[2]), new TextEncoder().encode(parts[0] + '.' + parts[1]));
  } catch (_) { return false; }
}

/* ── Website desk ────────────────────────────────────────────────────────────
 * /site/<path>  →  Command Center's /api/admin/<path>, for site-desk.js
 *
 * Command Center decides what is allowed: it checks this same Access token again, accepts only the Owner, and
 * answers a short list of routes (worker/hq/site.ts in OCScanner-Admin). Nothing is decided or stored here.
 */
const SITE_MAX_BODY = 1000000;

async function websiteDesk(request, url, env) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  const reply = (message, status) => new Response(JSON.stringify({ error: { message } }), { status, headers });
  if (!HQ_HOSTS.has(url.hostname)) return reply('HQ only', 403);
  if (!(await signedIn(request, env))) return reply('Sign in to HQ first', 403);
  if (!env.COMMAND_CENTER) return reply('Command Center is not connected yet', 503);
  const write = request.method !== 'GET';
  // A page on another site can't set these two, so it can't publish as the owner.
  if (write && (request.headers.get('Origin') !== url.origin || request.headers.get('X-HQ-Site') !== '1')) return reply('Refused', 403);
  const body = write ? await request.text() : undefined;
  if (write && body.length > SITE_MAX_BODY) return reply('That story is too long to save', 413);
  const target = 'https://command-center.internal/api/admin' + url.pathname.slice('/site'.length) + url.search;
  try {
    const r = await env.COMMAND_CENTER.fetch(new Request(target, {
      method: request.method, body,
      headers: { 'Cf-Access-Jwt-Assertion': request.headers.get('Cf-Access-Jwt-Assertion'), ...(write ? { 'Content-Type': 'application/json', Origin: url.origin, 'X-OCS-CSRF': '1' } : {}) },
    }));
    const type = r.headers.get('Content-Type') || '';
    // Library photos pass through as images; everything else is JSON.
    if (/^image\/(jpeg|png|webp)$/.test(type)) return new Response(r.body, { status: r.status, headers: { ...headers, 'Content-Type': type, 'Cache-Control': 'private, max-age=3600' } });
    return new Response(r.body, { status: r.status, headers });
  } catch (e) {
    console.error('website desk', e && e.message);
    return reply(write ? 'Command Center did not answer. Refresh to see whether the change went through.' : 'Command Center did not answer', 502);
  }
}

async function business(request, url, env) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers });
  if (!HQ_HOSTS.has(url.hostname)) return reply({ error: 'HQ only' }, 403);
  if (!(await signedIn(request, env))) return reply({ error: 'Sign in to HQ first' }, 403);
  if (url.pathname !== '/business/sync') return reply({ error: 'Not found' }, 404);
  if (!['GET', 'POST'].includes(request.method)) return reply({ error: 'Method not allowed' }, 405);
  if (!env.HQ_DB) return reply({ error: 'The HQ database is not connected' }, 503);
  try {
    return request.method === 'GET' ? await businessRead(url, env, reply) : await businessWrite(request, url, env, reply);
  } catch (e) {
    console.error('business sync', e && e.message);
    return reply({ error: 'The HQ database could not be reached' }, 503);
  }
}

async function businessRead(url, env, reply) {
  const since = Number(url.searchParams.get('since') || 0);
  if (!Number.isSafeInteger(since) || since < 0) return reply({ error: 'Bad since' }, 400);
  let rows = (await env.HQ_DB.prepare('SELECT kind, id, data, deleted, rev FROM hq_records WHERE rev > ? ORDER BY rev, kind, id LIMIT ?').bind(since, BUSINESS_PAGE).all()).results;
  const more = rows.length === BUSINESS_PAGE;
  // One save shares one rev (at most 200 records), so never stop in the middle of a rev.
  if (more) { const last = rows.at(-1).rev; rows = rows.filter(r => r.rev < last); }
  return reply({ rev: rows.length ? rows.at(-1).rev : since, more, records: rows.map(r => ({ kind: r.kind, id: r.id, data: r.deleted ? null : JSON.parse(r.data) })) });
}

async function businessWrite(request, url, env, reply) {
  if (request.headers.get('Origin') !== url.origin || request.headers.get('X-HQ-Business') !== '1') return reply({ error: 'Refused' }, 403);
  let input = null;
  const raw = await request.text();
  if (raw.length > BUSINESS_MAX_BODY) return reply({ error: 'Too much at once' }, 413);
  try { input = JSON.parse(raw); } catch (_) { /* handled below */ }
  const changes = input && input.changes;
  if (!Number.isSafeInteger(input?.cursor) || input.cursor < 0 || !Array.isArray(changes) || !changes.length || changes.length > BUSINESS_MAX_CHANGES) return reply({ error: 'Bad request' }, 400);
  const seen = new Set(), rows = [];
  for (const c of changes) {
    const okData = c && (c.data === null || (typeof c.data === 'object' && c.data !== undefined));
    if (!okData || !BUSINESS_KINDS.has(c.kind) || typeof c.id !== 'string' || !/^[\w.:-]{1,120}$/.test(c.id) || seen.has(c.kind + '|' + c.id)) return reply({ error: 'Bad record' }, 400);
    seen.add(c.kind + '|' + c.id);
    const data = JSON.stringify(c.data);
    if (data.length > BUSINESS_MAX_RECORD) return reply({ error: 'Record too large' }, 413);
    rows.push([c.kind, c.id, data, c.data === null ? 1 : 0]);
  }
  const db = env.HQ_DB, REV = "(SELECT value FROM hq_meta WHERE key = 'rev')";
  // A D1 batch is one transaction, so two devices saving together get separate revs.
  const out = await db.batch([
    db.prepare("UPDATE hq_meta SET value = value + 1 WHERE key = 'rev'"),
    db.prepare(`INSERT INTO hq_records (kind, id, data, deleted, rev, updated_at)
      SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'), ${REV}, ?2 FROM json_each(?1) WHERE true
      ON CONFLICT (kind, id) DO UPDATE SET data = excluded.data, deleted = excluded.deleted, rev = excluded.rev, updated_at = excluded.updated_at WHERE hq_records.rev <= ?3`)
      .bind(JSON.stringify(rows), new Date().toISOString(), input.cursor),
    db.prepare(`SELECT kind, id FROM hq_records WHERE rev = ${REV}`),
    db.prepare(`SELECT ${REV} AS rev`),
  ]);
  return reply({ rev: out[3].results[0].rev, applied: out[2].results.map(r => r.kind + '|' + r.id) });
}
