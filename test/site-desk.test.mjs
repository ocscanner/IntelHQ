// The website desk: the /site/* route and the story text conversion. Made-up data only: this repository is public.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const desk = createRequire(import.meta.url)('../site-desk.js');
const H = 'https://hq.ocscanner.media', TEAM = 'https://ocscanner-media.cloudflareaccess.com';
const worker = (await import('data:text/javascript;base64,' + Buffer.from(fs.readFileSync('hq-worker.js', 'utf8')).toString('base64'))).default;
const b64 = (x) => Buffer.from(x).toString('base64url');
const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
globalThis.fetch = async () => new Response(JSON.stringify({ keys: [{ ...jwk, kid: 'k1' }] }));
const head = b64(JSON.stringify({ alg: 'RS256', kid: 'k1' })) + '.' + b64(JSON.stringify({ iss: TEAM, aud: ['hq'], exp: Date.now() / 1000 + 600 }));
const good = head + '.' + b64(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(head))));

let env, seen, answer;
beforeEach(() => { seen = []; answer = () => Response.json({ ok: true }); env = { COMMAND_CENTER: { fetch: async (r) => { seen.push(r); return answer(); } } }; });
const req = (path, init = {}, tok = good, host = H) => worker.fetch(new Request(host + path, { ...init, headers: { ...(tok ? { 'Cf-Access-Jwt-Assertion': tok } : {}), ...init.headers } }), env);
const own = { Origin: H, 'X-HQ-Site': '1' };

test('only the signed-in owner on hq.ocscanner.media reaches Command Center', async () => {
  assert.equal((await req('/site/articles', {}, '')).status, 403);
  assert.equal((await req('/site/articles', {}, 'a.b.c')).status, 403);
  assert.equal((await req('/site/articles', {}, good, 'https://intelhq.x.workers.dev')).status, 403);
  assert.equal(seen.length, 0);
  assert.equal((await req('/site/articles?status=DRAFT')).status, 200);
  assert.equal(seen[0].url, 'https://command-center.internal/api/admin/articles?status=DRAFT');
  assert.equal(seen[0].headers.get('Cf-Access-Jwt-Assertion'), good);
  env = {}; assert.equal((await req('/site/articles')).status, 503);
});
test('another site cannot publish through HQ', async () => {
  for (const headers of [{}, { Origin: H }, { 'X-HQ-Site': '1' }, { ...own, Origin: 'https://evil.example' }]) assert.equal((await req('/site/articles/1/publish', { method: 'POST', body: '{}', headers })).status, 403);
  assert.equal(seen.length, 0);
  assert.equal((await req('/site/articles/1/publish', { method: 'POST', body: '{"version":1}', headers: own })).status, 200);
  assert.equal(seen[0].headers.get('Origin'), H); assert.equal(await seen[0].text(), '{"version":1}');
  assert.equal((await req('/site/articles', { method: 'POST', body: 'x'.repeat(1000001), headers: own })).status, 413);
});
test('only photos and JSON come back, and a lost answer is not called a success', async () => {
  answer = () => new Response('<script>', { headers: { 'Content-Type': 'text/html', 'Set-Cookie': 'a=b' } });
  let r = await req('/site/articles');
  assert.match(r.headers.get('Content-Type'), /json/); assert.equal(r.headers.get('Set-Cookie'), null);
  answer = () => new Response('img', { headers: { 'Content-Type': 'image/png' } });
  r = await req('/site/media/1/content'); assert.equal(r.headers.get('Content-Type'), 'image/png');
  answer = () => { throw new Error('gone'); };
  r = await req('/site/articles', { method: 'POST', body: '{}', headers: own });
  assert.equal(r.status, 502); assert.match((await r.json()).error.message, /Refresh/);
});

test('story text becomes clean HTML', () => {
  assert.equal(desk.textToHtml('First line\nsecond\n\n## Head\n\n- a\n- b\n\n1. x\n2. y\n\n> said'), '<p>First line<br>second</p><h2>Head</h2><ul><li><p>a</p></li><li><p>b</p></li></ul><ol><li><p>x</p></li><li><p>y</p></li></ol><blockquote><p>said</p></blockquote>');
  assert.equal(desk.textToHtml('**Bold** and *it* at [the city](https://example.com/a_(b)?x=1&y=2)'), '<p><strong>Bold</strong> and <em>it</em> at <a href="https://example.com/a_(b)?x=1&amp;y=2">the city</a></p>');
  assert.equal(desk.textToHtml('<img src=x onerror=1> & "q"'), '<p>&lt;img src=x onerror=1&gt; &amp; &quot;q&quot;</p>');
  assert.doesNotMatch(desk.textToHtml('[x](javascript:alert(1))'), /<a/);
  assert.equal(desk.textToHtml('5 * 3 * 2 costs $5'), '<p>5 * 3 * 2 costs $5</p>');
});
test('a saved story opens as the same text', () => {
  for (const t of ['One.\n\nTwo & three < four "five" it’s it\'s', '## Head\n\nText\nnext line\n\n### Sub\n\n- a **b**\n- c\n\n1. x\n2. y\n\n> q\n> r\n\nEnd [link](https://example.com/?a=1&b=2) *now*', 'Text &amp; literal']) assert.equal(desk.htmlToText(desk.textToHtml(t)), t);
  assert.equal(desk.htmlToText('<p>See <a target="_blank" rel="noopener noreferrer" href="https://example.com">this</a> &amp; &#39;that&#39;.</p>'), "See [this](https://example.com) & 'that'.");
});
test('a story the box cannot keep is left alone', () => {
  for (const html of ['<p>a</p><img src="/api/v1/media/1">', '<figure><figcaption>x</figcaption></figure>', '<p><u>a</u></p>', '<h4>a</h4>', '<ul><li><p>a</p><ul><li><p>b</p></li></ul></li></ul>', '<p># not a mark</p><p>- dash line</p>', '<p>a **b** c</p>']) assert.equal(desk.htmlToText(html), null, html);
});
test('sources, summaries and links', () => {
  assert.deepEqual(desk.parseSources('City of Anaheim https://example.com/a\nhttps://www.example.org/b\n\nno link'), { sources: [{ label: 'City of Anaheim', url: 'https://example.com/a' }, { label: 'example.org', url: 'https://www.example.org/b' }], bad: ['no link'] });
  assert.equal(desk.summaryOf('## Head\n\nFirst **bold** line.\n\nSecond.'), 'First bold line.');
  assert.ok(desk.summaryOf('word '.repeat(200)).length <= 280);
  for (const ok of ['', '/live', 'https://example.com']) assert.ok(desk.linkOk(ok));
  for (const bad of ['//evil.example', '/\\evil.example', 'http://example.com', 'javascript:1']) assert.ok(!desk.linkOk(bad), bad);
});
test('a news item brings its link and headline, never its text', () => {
  assert.deepEqual(desk.draftFromItem({ title: 'Fire &amp; smoke', url: 'https://example.com/1', source: 'Example News' }), { headline: 'Fire & smoke', body: '', sources: 'Example News https://example.com/1', from: 'Fire & smoke' });
  assert.equal(desk.draftFromItem({ title: 'x', url: 'javascript:alert(1)' }).sources, '');
  assert.equal(desk.draftFromItem({ title: 'Flood Watch', body: 'Official text', url: 'https://example.gov', source: 'NWS' }).from, '');
});
test('the most serious live banner is the one showing', () => {
  const b = (id, level, more = {}) => ({ id, level, status: 'ACTIVE', startsAt: null, endsAt: null, updatedAt: '2026-01-0' + id, ...more }), now = Date.parse('2026-02-01');
  assert.equal(desk.bannerShowing([b('1', 'INFO'), b('2', 'WARNING'), b('3', 'WARNING'), b('4', 'EMERGENCY', { endsAt: '2026-01-05' })], now).id, '3');
  assert.equal(desk.bannerShowing([b('1', 'INFO', { status: 'ARCHIVED' })], now), null);
});
