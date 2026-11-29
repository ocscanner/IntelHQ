// Run from workers/ocs-global-intel:  node --test test/
// No dependencies: upstream feeds are faked, and D1 is played by Node's built-in SQLite.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

// ── D1 stand-in ──
function d1() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8'));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    first: async () => db.prepare(sql).get(...args) || null,
    run: async () => { db.prepare(sql).run(...args); return { success: true }; },
    _exec: () => db.prepare(sql).run(...args),
  });
  return { prepare: (sql) => stmt(sql), batch: async (list) => { db.exec('BEGIN'); try { list.forEach((s) => s._exec()); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; } return []; }, raw: db };
}

// ── Fake upstreams (formats taken from the live feeds on Nov 29, 2026) ──
const NOW = Date.parse('2026-11-29T20:00:00Z');
const ago = (min) => NOW - min * 60e3;
const isoAgo = (min) => new Date(ago(min)).toISOString();
const quake = (id, mag, place, lat, lon, min, extra = {}) => ({ type: 'Feature', id, properties: { mag, place, time: ago(min), url: 'https://earthquake.usgs.gov/earthquakes/eventpage/' + id, title: `M ${mag} - ${place}`, tsunami: 0, alert: null, ...extra }, geometry: { type: 'Point', coordinates: [lon, lat, 10] } });
const rss = (items) => `<?xml version="1.0"?><rss xmlns:geo="http://www.w3.org/2003/01/geo/wgs84_pos#" xmlns:gdacs="http://www.gdacs.org"><channel><title>Feed</title>${items.join('')}</channel></rss>`;
const rssItem = (title, link, min, desc = '') => `<item><title><![CDATA[${title}]]></title><link>${link}</link><description>${desc}</description><pubDate>${new Date(ago(min)).toUTCString()}</pubDate></item>`;

let failGdacs = false;
const calls = [];
globalThis.fetch = async (input) => {
  const url = String(input instanceof Request ? input.url : input);
  calls.push(url);
  const J = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const T = (s) => new Response(s, { status: 200 });
  if (url.includes('summary/2.5_day.geojson')) return J({ type: 'FeatureCollection', features: [
    quake('us6000aaaa', 6.4, '40 km S of Hualien City, Taiwan', 23.6, 121.6, 30, { alert: 'yellow' }),
    quake('us6000bbbb', 4.6, '5 km SSW of Bayano, Panama', 9.0, -78.8, 90),
  ] });
  if (url.includes('fdsnws/event/1/query')) return J({ type: 'FeatureCollection', features: [quake('ci40000001', 3.1, '6 km NE of Yorba Linda, CA', 33.93, -117.76, 20)] });
  if (url.includes('api.weather.gov/alerts/active?area=CA')) return J({ features: [
    { id: 'urn:oid:2.49.0.1.840.0.socal1', properties: { id: 'urn:oid:2.49.0.1.840.0.socal1', '@id': 'https://api.weather.gov/alerts/urn:oid:2.49.0.1.840.0.socal1', status: 'Actual', event: 'Wind Advisory', severity: 'Moderate', areaDesc: 'Santa Ana Mountains and Foothills', headline: 'Wind Advisory until Mon 4 PM', sent: isoAgo(60), onset: isoAgo(30), ends: new Date(NOW + 20 * 3600e3).toISOString(), senderName: 'NWS San Diego CA', geocode: { SAME: ['006059', '006065'] } }, geometry: null },
    { id: 'urn:x:norcal', properties: { id: 'urn:x:norcal', status: 'Actual', event: 'Flood Watch', severity: 'Severe', areaDesc: 'Fresno County', sent: isoAgo(50), onset: isoAgo(10), senderName: 'NWS Hanford CA', geocode: { SAME: ['006019'] } }, geometry: null },
  ] });
  if (url.includes('api.weather.gov/alerts/active?status=actual')) return J({ features: [
    { id: 'urn:x:tx', properties: { id: 'urn:x:tx', status: 'Actual', event: 'Tornado Warning', severity: 'Extreme', areaDesc: 'Dallas, TX', sent: isoAgo(15), onset: isoAgo(15), senderName: 'NWS Fort Worth TX', geocode: { SAME: ['048113'] } }, geometry: { type: 'Polygon', coordinates: [[[-96.9, 32.7], [-96.7, 32.7], [-96.7, 32.9], [-96.9, 32.9], [-96.9, 32.7]]] } },
  ] });
  if (url.includes('gdacs.org')) {
    if (failGdacs) return new Response('down', { status: 503 });
    return T(rss([`<item><title>Orange earthquake alert (Magnitude 6.4M, Depth:10km) in Taiwan</title><link>https://www.gdacs.org/report.aspx?eventid=1500001&amp;eventtype=EQ</link><description>Taiwan quake</description><pubDate>${new Date(ago(25)).toUTCString()}</pubDate><geo:lat>23.62</geo:lat><geo:long>121.58</geo:long><gdacs:eventtype>EQ</gdacs:eventtype><gdacs:alertlevel>Orange</gdacs:alertlevel><gdacs:eventid>1500001</gdacs:eventid></item>`]));
  }
  if (url.includes('eonet.gsfc.nasa.gov')) return J({ events: [{ id: 'EONET_1', title: 'Wildfire in Sonora, Mexico', link: 'https://eonet.gsfc.nasa.gov/api/v3/events/EONET_1', categories: [{ id: 'wildfires', title: 'Wildfires' }], sources: [{ id: 'IRWIN', url: 'https://example.org/fire' }], geometry: [{ magnitudeValue: 800, magnitudeUnit: 'acres', date: isoAgo(600), type: 'Point', coordinates: [-110.9, 29.1] }] }] });
  if (url.includes('WFIGS_Incident_Locations_Current')) return J({ features: [{ attributes: { IncidentName: 'CANYON', IncidentSize: 1250, PercentContained: 20, POOCounty: 'Orange', POOState: 'US-CA', FireDiscoveryDateTime: ago(180), UniqueFireIdentifier: '2026-CAORC-000123' }, geometry: { x: -117.70, y: 33.85 } }] });
  if (url.includes('noaa-planetary-k-index.json')) return J([{ time_tag: '2026-11-29T15:00:00', Kp: 6.33, a_running: 80, station_count: 8 }]);
  if (url.includes('xray-flares-latest.json')) return J([{ time_tag: isoAgo(5), max_class: 'M2.1', max_time: isoAgo(40), begin_time: isoAgo(55) }]);
  if (url.includes('api.gdeltproject.org')) return J({ articles: [
    { url: 'https://www.reuters.com/world/asia/taiwan-quake-1', title: 'Strong earthquake shakes eastern Taiwan, buildings sway in Taipei', seendate: '20261129T194500Z', domain: 'reuters.com' },
    { url: 'https://apnews.com/taiwan-quake', title: 'Strong earthquake shakes eastern Taiwan as buildings sway in Taipei', seendate: '20261129T194000Z', domain: 'apnews.com' },
    { url: 'https://example.com/motorcade', title: 'Presidential motorcade route set for Los Angeles visit', seendate: '20261129T193000Z', domain: 'example.com' },
  ] });
  if (url.includes('feeds.bbci.co.uk')) return T(rss([rssItem('Israel and Lebanon agree to extend ceasefire talks', 'https://www.bbc.com/news/world-1', 45), rssItem('Secret Service reviews protectee travel plans', 'https://www.bbc.com/news/world-2', 40)]));
  if (url.includes('aljazeera.com')) return T(rss([rssItem('Israel, Lebanon agree to extend ceasefire talks, officials say', 'https://www.aljazeera.com/news/1', 50)]));
  if (url.includes('channelnewsasia') || url.includes('theguardian') || url.includes('npr.org') || url.includes('timesofisrael')) return T(rss([]));
  if (url.includes('caltrans-gis.dot.ca.gov')) return J({ features: [{ attributes: { OBJECTID: 1552, locationName: 'I-605 : (502) Spring St', nearbyPlace: 'Long Beach', route: 'I-605', direction: 'North', county: 'Los Angeles', district: 7, latitude: 33.81063, longitude: -118.08115, currentImageURL: 'http://cwwp2.dot.ca.gov/data/d7/cctv/image/i605springst/i605springst.jpg', streamingVideoURL: 'https://wzmedia.dot.ca.gov/D7/N605_Spring.stream/playlist.m3u8', currentImageUpdateFrequency: 2 } }] });
  if (url.includes('known_exploited_vulnerabilities.json')) return J({ catalogVersion: '2026.11.28', vulnerabilities: [
    { cveID: 'CVE-2026-41234', vendorProject: 'Fortinet', product: 'FortiOS', vulnerabilityName: 'Heap Overflow', dateAdded: '2026-11-28', shortDescription: 'A heap overflow lets a remote attacker run code.', dueDate: '2026-12-19', knownRansomwareCampaignUse: 'Known' },
    { cveID: 'CVE-2026-40001', vendorProject: 'Microsoft', product: 'Windows', vulnerabilityName: 'Privilege Escalation', dateAdded: '2026-11-27', shortDescription: 'Local privilege escalation.', dueDate: '2026-12-18', knownRansomwareCampaignUse: 'Unknown' },
    { cveID: 'CVE-2019-0001', vendorProject: 'Old', product: 'Thing', vulnerabilityName: 'Old bug', dateAdded: '2022-01-10', shortDescription: 'Old.', knownRansomwareCampaignUse: 'Unknown' },
    { cveID: 'not-a-cve', vendorProject: 'Bad', product: 'Row', dateAdded: '2026-11-28' },
  ] });
  if (url.includes('list=geosearch')) return J({ query: { geosearch: [{ title: 'Yorba Linda, California', dist: 2300 }] } });
  if (url.includes('rest_v1/page/summary')) return J({ title: 'Yorba Linda, California', description: 'City in Orange County', extract: 'Yorba Linda is a city in Orange County.', content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Yorba_Linda,_California' } } });
  return new Response('not faked: ' + url, { status: 404 });
};

const mod = await import('../src/index.js');
const worker = mod.default;
const env = { DB: d1() };
const get = async (path, headers = {}) => {
  const r = await worker.fetch(new Request('https://ocs-global-intel.internal' + path, { headers }), env, { waitUntil() {} });
  return { status: r.status, body: await r.json() };
};

test('collection runs every feed and records health', async () => {
  const report = await mod.collect(env, NOW, { force: true });
  // 11 keyless feeds run; ship tracking (AIS) is skipped until its key is set.
  assert.equal(report.length, 11);
  assert.ok(!report.some((r) => r.feed === 'ais'));
  assert.ok(report.every((r) => r.ok), JSON.stringify(report.filter((r) => !r.ok)));
  const h = await get('/v1/health');
  assert.equal(h.status, 200);
  assert.equal(h.body.feeds.length, 12);
  assert.ok(h.body.feeds.every((f) => f.terms));
  const ais = h.body.feeds.find((f) => f.id === 'ais');
  assert.equal(ais.off, true);
  assert.equal(ais.ok, false);
  assert.match(ais.terms, /AISSTREAM_KEY/);
});

test('public internet requests are refused', async () => {
  const r = await get('/v1/items?preset=socal', { 'CF-Connecting-IP': '203.0.113.9' });
  assert.equal(r.status, 403);
});

test('nothing can be written through the API', async () => {
  const r = await worker.fetch(new Request('https://x/v1/items', { method: 'POST', body: '{}' }), env, {});
  assert.equal(r.status, 405);
});

test('SoCal preset: local quake, OC alert with hazard end time, fire; Fresno alert left out', async () => {
  const { body } = await get('/v1/items?preset=socal');
  const titles = body.clusters.map((c) => c.title);
  assert.ok(titles.some((t) => /Yorba Linda/.test(t)), 'M3.1 Yorba Linda quake');
  const alert = body.clusters.find((c) => c.kind === 'alert');
  assert.ok(alert && /Wind Advisory/.test(alert.title));
  assert.ok(alert.ends, 'alerts carry the hazard end (ends), not the message expiry');
  assert.ok(titles.some((t) => /CANYON Fire/.test(t)));
  assert.ok(!titles.some((t) => /Fresno/.test(t)));
  assert.ok(body.clusters.every((c) => c.verification === 'official' || c.kind === 'news'));
});

test('USGS and GDACS reports of the same Taiwan quake become one official cluster', async () => {
  const { body } = await get('/v1/items?preset=indopac');
  const tw = body.clusters.filter((c) => c.family === 'quake' && /Taiwan/i.test(c.title));
  assert.equal(tw.length, 1);
  assert.equal(tw[0].verification, 'official');
  assert.ok(tw[0].sources.includes('USGS') && tw[0].sources.includes('GDACS'));
  assert.equal(tw[0].severity, 3);
});

test('the same story from two outlets is corroborated; a single outlet stays unverified', async () => {
  const { body } = await get('/v1/items?preset=mideast');
  const ceasefire = body.clusters.find((c) => /ceasefire/i.test(c.title));
  assert.ok(ceasefire, 'ceasefire story present');
  assert.equal(ceasefire.verification, 'corroborated');
  assert.equal(ceasefire.sourceCount, 2);
});

test('protective-operations items never reach any output', async () => {
  for (const p of ['socal', 'us', 'mideast', 'indopac', 'space']) {
    const { body } = await get('/v1/items?preset=' + p);
    assert.ok(!body.clusters.some((c) => /motorcade|secret service|protectee/i.test(c.title + JSON.stringify(c.items))), p);
  }
  const top = await get('/v1/top?n=15');
  assert.ok(!JSON.stringify(top.body).match(/motorcade|secret service/i));
  const brief = await get('/v1/brief?preset=us');
  assert.ok(!/motorcade|secret service/i.test(brief.body.text + brief.body.prompt));
  const h = await get('/v1/health');
  assert.ok(h.body.blockedLastRun >= 2, 'blocked items are counted in health');
});

test('US preset keeps warnings only; space preset gets the geomagnetic storm and flare', async () => {
  const us = (await get('/v1/items?preset=us')).body.clusters;
  assert.ok(us.some((c) => /Tornado Warning/.test(c.title)));
  assert.ok(!us.some((c) => c.kind === 'alert' && /Advisory/.test(c.title)), 'advisories only in SoCal');
  const space = (await get('/v1/items?preset=space')).body.clusters;
  assert.ok(space.some((c) => /Geomagnetic storm G2/.test(c.title)));
  assert.ok(space.some((c) => /Solar flare M2\.1/.test(c.title)));
});

test('top items for the AI digest are official or corroborated only', async () => {
  const { body } = await get('/v1/top?n=10');
  assert.ok(body.items.length > 0);
  assert.ok(body.items.every((i) => i.verification === 'official' || i.verification === 'corroborated'));
  assert.ok(body.items.length <= 10);
  assert.ok(!body.items.some((i) => /Panama/.test(i.title)), 'a distant M4.6 is below the public digest bar');
  assert.ok(body.items.some((i) => /Wind Advisory/.test(i.title)), 'official SoCal items make the bar');
});

test('a headline from the broad US query only counts as US news when it names no other place', async () => {
  const { _parse } = await import('../src/feeds.js');
  const { regionsFor } = await import('../src/presets.js');
  const [taiwan, local] = _parse.gdeltItems({ articles: [
    { url: 'https://a.com/1', title: 'Strong earthquake shakes eastern Taiwan', seendate: '20261129T194500Z', domain: 'a.com' },
    { url: 'https://b.com/2', title: 'Evacuation ordered after chemical plant explosion', seendate: '20261129T194500Z', domain: 'b.com' },
  ] }, 'us');
  assert.deepEqual(regionsFor(taiwan), ['indopac']);
  assert.deepEqual(regionsFor(local), ['us']);
});

test('template brief has no AI and a Copy for Claude prompt', async () => {
  const { body } = await get('/v1/brief?preset=socal');
  assert.match(body.text, /OC Scanner · Global brief · Southern California/);
  assert.match(body.text, /OFFICIAL/);
  assert.match(body.prompt, /using ONLY the items below/);
  assert.ok(!calls.some((u) => u.includes('anthropic.com')), 'no AI calls');
});

test('cameras: California only, https images, clamped box', async () => {
  const ok = await get('/v1/cameras?bbox=-118.3,33.6,-117.6,34.0');
  assert.equal(ok.body.cameras.length, 1);
  assert.match(ok.body.cameras[0].image, /^https:\/\/cwwp2/);
  const outside = await get('/v1/cameras?bbox=-100,30,-99,31');
  assert.equal(outside.body.cameras.length, 0);
  const bad = await get('/v1/cameras?bbox=nope');
  assert.equal(bad.status, 400);
});

test('dossier: nearest Wikipedia place plus nearby items', async () => {
  const { body } = await get('/v1/dossier?lat=33.9&lon=-117.75');
  assert.equal(body.place.title, 'Yorba Linda, California');
  assert.ok(body.clusters.some((c) => /Yorba Linda/.test(c.title)));
});

test('a failing feed is recorded and the rest still update', async () => {
  failGdacs = true;
  const report = await mod.collect(env, NOW + 11 * 60e3, { only: ['gdacs', 'usgs-world'] });
  const g = report.find((r) => r.feed === 'gdacs');
  assert.equal(g.ok, false);
  assert.match(g.error, /503/);
  const h = (await get('/v1/health')).body.feeds.find((f) => f.id === 'gdacs');
  assert.equal(h.ok, false);
  assert.match(h.lastError, /503/);
  failGdacs = false;
});

test('feeds only run when due', async () => {
  const before = calls.length;
  await mod.collect(env, NOW + 12 * 60e3);   // 1 min after the last run of usgs-world/gdacs
  const ran = calls.slice(before);
  assert.ok(!ran.some((u) => u.includes('gdacs.org')), 'gdacs ran 1 min ago, waits 10');
  assert.ok(ran.some((u) => u.includes('eonet')) === false, 'eonet waits 30 min');
});

test('held items: listed only on /v1/held, labelled by rule, no locations, nowhere else', async () => {
  const { body } = await get('/v1/held?hours=72');
  const titles = body.items.map((i) => i.title);
  assert.ok(titles.some((t) => /motorcade/i.test(t)), 'motorcade headline held');
  assert.ok(titles.some((t) => /Secret Service/i.test(t)), 'Secret Service headline held');
  const m = body.items.find((i) => /motorcade/i.test(i.title));
  assert.equal(m.rule, 'Motorcade');
  assert.ok(body.items.every((i) => !('lat' in i) && !('lon' in i)), 'a reading list, not a tracker');
  assert.ok(body.items.every((i) => i.url), 'each links to its source');
  // Still nowhere in the automated outputs.
  for (const p of ['socal', 'us', 'mideast', 'indopac', 'space']) {
    const r = await get('/v1/items?preset=' + p);
    assert.ok(!JSON.stringify(r.body).match(/motorcade|secret service/i), p);
  }
  assert.ok(!JSON.stringify((await get('/v1/top?n=15')).body).match(/motorcade|secret service/i));
  assert.ok(!JSON.stringify((await get('/v1/brief?preset=us')).body).match(/motorcade|secret service/i));
});

test('held list is also refused from the public internet', async () => {
  const r = await get('/v1/held', { 'CF-Connecting-IP': '203.0.113.9' });
  assert.equal(r.status, 403);
});

test('K-index readings 3 hours apart during one storm are one item, at its strongest level', async () => {
  const { clusterItems } = await import('../src/cluster.js');
  const { _parse } = await import('../src/feeds.js');
  const a = _parse.swpcItems([{ time_tag: '2026-11-29T12:00:00', Kp: 5.33 }], []);
  const b = _parse.swpcItems([{ time_tag: '2026-11-29T15:00:00', Kp: 7.0 }], []);
  const c = _parse.swpcItems([{ time_tag: '2026-11-27T03:00:00', Kp: 6.0 }], []);   // a separate storm two days earlier
  const out = clusterItems([...a, ...b, ...c], NOW);
  assert.equal(out.length, 2);
  const now = out.find((x) => x.lastAt.startsWith('2026-11-29'));
  assert.match(now.title, /G3/);
  assert.equal(now.itemCount, 2);
});

test('a source answering 429 is marked rate-limited and retried later, not every run', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input) => { const u = String(input instanceof Request ? input.url : input); if (u.includes('eonet')) { calls.push(u); return new Response('slow down', { status: 429 }); } return realFetch(input); };
  const t0 = NOW + 60 * 60e3;
  await mod.collect(env, t0, { only: ['eonet'] });
  let h = (await get('/v1/health')).body.feeds.find((f) => f.id === 'eonet');
  assert.equal(h.ok, false);
  assert.equal(h.limited, true);
  const before = calls.length;
  await mod.collect(env, t0 + 31 * 60e3);               // normal gap is 30 min; after a 429 it is 120
  assert.ok(!calls.slice(before).some((u) => u.includes('eonet')), 'not retried after 31 min');
  const mid = calls.length;
  await mod.collect(env, t0 + 121 * 60e3);
  assert.ok(calls.slice(mid).some((u) => u.includes('eonet')), 'retried once the 4x gap has passed');
  globalThis.fetch = realFetch;
  await mod.collect(env, t0 + 242 * 60e3);
  h = (await get('/v1/health')).body.feeds.find((f) => f.id === 'eonet');
  assert.equal(h.ok, true);
  assert.equal(h.limited, false);
});


// ── Added Nov 29: CISA KEV, ships (AIS), statewide cameras ──
test('CISA KEV: last 14 days only, ransomware raises severity, in the US list, never in the digest', async () => {
  const { _parse } = await import('../src/feeds.js');
  const items = _parse.kevItems({ vulnerabilities: [
    { cveID: 'CVE-2026-41234', vendorProject: 'Fortinet', product: 'FortiOS', dateAdded: '2026-11-28', knownRansomwareCampaignUse: 'Known' },
    { cveID: 'CVE-2019-0001', vendorProject: 'Old', product: 'Thing', dateAdded: '2022-01-10' },
    { cveID: 'bad', dateAdded: '2026-11-28' },
  ] }, NOW);
  assert.equal(items.length, 1);
  assert.equal(items[0].severity, 2);
  assert.equal(items[0].official, true);
  assert.equal(items[0].sourceUrl, 'https://nvd.nist.gov/vuln/detail/CVE-2026-41234');
  const us = await get('/v1/items?preset=us');
  const cyber = us.body.clusters.filter((c) => c.kind === 'cyber');
  assert.equal(cyber.length, 2);
  const socal = await get('/v1/items?preset=socal');
  assert.ok(!socal.body.clusters.some((c) => c.kind === 'cyber'));
  const top = await get('/v1/top?n=15');
  assert.ok(!top.body.items.some((i) => i.kind === 'cyber'));
});

test('ships: off without a key; messages merge, stale vessels drop, nothing becomes an item', async () => {
  const ships = await import('../src/ships.js');
  const off = await get('/v1/ships');
  assert.equal(off.body.off, true);
  assert.deepEqual(off.body.ships, []);

  const keyed = { DB: env.DB, AISSTREAM_KEY: 'test-key' };
  const pos = (mmsi, lat, lon, name) => ({ MessageType: 'PositionReport', MetaData: { MMSI: mmsi, ShipName: name + '@@@', latitude: lat, longitude: lon }, Message: { PositionReport: { Sog: 12.3, Cog: 270, TrueHeading: 511, NavigationalStatus: 0 } } });
  const stat = (mmsi, type, dest) => ({ MessageType: 'ShipStaticData', MetaData: { MMSI: mmsi, ShipName: '' }, Message: { ShipStaticData: { Type: type, Destination: dest, Dimension: { A: 200, B: 66 } } } });
  let sentKey = null;
  const fakeListen = (msgs) => async (key, ms, on) => { sentKey = key; msgs.forEach(on); return msgs.length; };

  const r1 = await ships.collectShips(keyed, NOW, { listenFn: fakeListen([pos(366999001, 33.74, -118.21, 'EVER GIVEN'), stat(366999001, 71, 'LONG BEACH'), pos(12345, 33.7, -118.2, 'BAD MMSI')]) });
  assert.equal(sentKey, 'test-key');
  assert.equal(r1.count, 1);
  const later = NOW + 40 * 60e3;   // 40 minutes on: the first ship has gone quiet
  const r2 = await ships.collectShips(keyed, later, { listenFn: fakeListen([pos(367000002, 33.6, -118.0, 'PACIFIC TUG')]) });
  assert.equal(r2.count, 1);
  const on = await mod.default.fetch(new Request('https://x/v1/ships'), keyed, {});
  const body = await on.json();
  assert.equal(body.off, false);
  assert.equal(body.ships.length, 1);
  assert.equal(body.ships[0].name, 'PACIFIC TUG');
  assert.equal(body.ships[0].heading, null);   // 511 = not available

  const one = new Map();
  ships.applyAisMessage(one, pos(366999001, 33.74, -118.21, 'EVER GIVEN'), new Date(NOW).toISOString());
  ships.applyAisMessage(one, stat(366999001, 71, 'LONG BEACH@@'), new Date(NOW).toISOString());
  const v = one.get('366999001');
  assert.equal(v.name, 'EVER GIVEN');
  assert.equal(v.cat, 'cargo');
  assert.equal(v.dest, 'LONG BEACH');
  assert.equal(v.len, 266);
  assert.equal(ships.shipCategory(35), 'government');
  assert.equal(ships.shipCategory(84), 'tanker');

  // Ship positions never enter the item store.
  const n = env.DB.raw.prepare("SELECT COUNT(*) AS n FROM items WHERE id LIKE '%3669%'").get().n;
  assert.equal(n, 0);
});

test('cameras: statewide box, HLS-only streams, nearest cameras to a point', async () => {
  assert.equal(mod.hlsStream('rtsp://10.1.1.1/live'), null);
  assert.equal(mod.hlsStream(' https://wzmedia.dot.ca.gov/D7/x.stream/playlist.m3u8 '), 'https://wzmedia.dot.ca.gov/D7/x.stream/playlist.m3u8');
  assert.equal(mod.hlsStream('http://wzmedia.dot.ca.gov/D7/x.stream/playlist.m3u8'), 'https://wzmedia.dot.ca.gov/D7/x.stream/playlist.m3u8');
  assert.equal(mod.mapCamera({ attributes: { OBJECTID: 9, latitude: 34, longitude: -118, inService: 'False', currentImageURL: 'https://cwwp2.dot.ca.gov/a.jpg', streamingVideoURL: 'https://wzmedia.dot.ca.gov/x/playlist.m3u8' } }).stream, null);
  const bay = await get('/v1/cameras?bbox=-122.6,37.5,-122.2,37.9');   // San Francisco: now covered
  assert.equal(bay.status, 200);
  assert.ok(bay.body.cameras.length >= 1);
  const nv = await get('/v1/cameras?bbox=-119.9,39.4,-119.7,39.6');    // Reno sits just outside the box edge
  assert.ok(nv.status === 200);
  const near = await get('/v1/cameras?near=33.81,-118.08&km=5');
  assert.equal(near.status, 200);
  assert.equal(near.body.cameras.length, 1);
  assert.equal(near.body.cameras[0].stream, 'https://wzmedia.dot.ca.gov/D7/N605_Spring.stream/playlist.m3u8');
  assert.ok(near.body.cameras[0].km < 1);
  const far = await get('/v1/cameras?near=40.7,-74.0');
  assert.deepEqual(far.body.cameras, []);
  const bad = await get('/v1/cameras?near=abc');
  assert.equal(bad.status, 400);
});
