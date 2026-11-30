/**
 * intelhq Worker entry — serves IntelHQ's files as before, plus one same-origin route:
 *
 *   hq.ocscanner.media/gi/*  →  ocs-global-intel (service binding GLOBAL_INTEL), read-only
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
