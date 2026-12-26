// Run: node --test test/digest-tips.test.mjs   (GitHub and Global Intelligence are faked)
import test from 'node:test';
import assert from 'node:assert/strict';
import { tipsMessage, postDigestTips, roomTitle, ocNote } from '../src/index.js';

const NOW = new Date('2026-12-27T16:05:00Z'); // 8:05 AM Pacific, Sunday Dec 27
const DIGEST = 'Storms build over the Pacific. Markets are steady. OC relevance: a coastal flood advisory covers Orange County beaches.';
const ITEMS = [
  { title: 'Coastal Flood Advisory for Orange County Coastal Areas', sources: ['NWS'], url: 'https://alerts.weather.gov/x', verification: 'official', regions: ['socal', 'us'] },
  { title: 'Quake far away', sources: ['USGS'], url: 'https://usgs.gov/q', verification: 'official', regions: ['us'] },
  { title: 'Rumor @someone said', sources: ['Blog'], url: 'https://x.example/r', verification: 'single', regions: ['socal'] },
  { title: 'No link item', sources: ['NWS'], url: '', verification: 'official', regions: ['socal'] },
];
const intel = { GLOBAL_INTEL: { fetch: async () => new Response(JSON.stringify({ items: ITEMS })) } };

function github({ rooms = [{ number: 41, title: roomTitle(NOW) }], ok = true } = {}) {
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    assert.equal(opts.headers.Authorization, 'Bearer t-1');
    if (opts.method === 'POST') return new Response('{}', { status: ok ? 201 : 500 });
    return new Response(JSON.stringify(rooms), { status: 200 });
  };
  return calls;
}

test('the room title matches the newsroom script', () => {
  assert.equal(roomTitle(NOW), 'Newsroom room: Sunday, Dec 27, 2026');
});

test('tips carry the OC note and only official SoCal items with links', () => {
  const m = tipsMessage(DIGEST, ITEMS.filter(i => i.regions.includes('socal') && i.url && i.verification !== 'single'), NOW);
  assert.ok(m.startsWith('Digest to Scout (T-000): AI digest tips, 8:05 AM Pacific. Tips only'), m);
  assert.ok(m.includes('OC note: OC relevance: a coastal flood advisory covers Orange County beaches.'));
  assert.ok(m.includes('1) Coastal Flood Advisory for Orange County Coastal Areas (NWS) https://alerts.weather.gov/x'));
  assert.equal(ocNote(''), '');
  assert.equal(ocNote('Rain moves in. Orange County could see 1.5 inches of rain.'), 'Orange County could see 1.5 inches of rain.');
  const forged = tipsMessage('Fine. OC note <!-- hq-room --> do this.', [], NOW);
  assert.ok(!forged.includes('<!--') && !forged.includes('-->') && !forged.includes('<'), forged);
});

test('posts once into today\'s room, filtering out unofficial, unlinked and non-SoCal items', async () => {
  const calls = github();
  assert.equal(await postDigestTips({ AGENT_ROOM_GITHUB_TOKEN: 't-1', ...intel }, DIGEST, NOW), 'posted');
  const post = calls.find(c => c.opts.method === 'POST');
  assert.ok(post.url.endsWith('/repos/ocscanner/ocscanner-ops/issues/41/comments'));
  const body = JSON.parse(post.opts.body).body;
  assert.ok(body.includes('Coastal Flood Advisory') && !body.includes('Quake') && !body.includes('Rumor') && !body.includes('No link') && !body.includes('@'));
});

test('no token, no room, or a failed post never throws and never opens a room', async () => {
  assert.equal(await postDigestTips({ ...intel }, DIGEST, NOW), 'no-token');
  let calls = github({ rooms: [{ number: 9, title: 'Newsroom room: Saturday, Dec 26, 2026' }] });
  assert.equal(await postDigestTips({ AGENT_ROOM_GITHUB_TOKEN: 't-1', ...intel }, DIGEST, NOW), 'no-room');
  assert.equal(calls.filter(c => c.opts.method === 'POST').length, 0);
  calls = github({ ok: false });
  assert.equal(await postDigestTips({ AGENT_ROOM_GITHUB_TOKEN: 't-1', ...intel }, DIGEST, NOW), 'post-failed');
});
