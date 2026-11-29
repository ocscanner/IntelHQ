// Feed adapters. Each returns normalized items:
//   { id, kind, family, title, summary, lat, lon, at, source, outlet, sourceUrl, license,
//     official, severity (0–3), magnitude?, ends?, regions? }
// Every source here is public and keyless. Terms are noted per feed and repeated in /v1/health.

import { fetchJSON, fetchText, rssItems, rssLink, xmlField, num, iso, gdeltDate, hostOf, safeUrl, clip } from './util.js';
import { PRESETS } from './presets.js';
import { collectShips } from './ships.js';

const SOCAL = PRESETS.find((p) => p.id === 'socal');

// ── USGS earthquakes (public domain) ──
function quakeItems(fc, tag) {
  return (fc.features || []).map((f) => {
    const p = f.properties || {};
    const [lon, lat] = (f.geometry && f.geometry.coordinates) || [];
    const mag = num(p.mag);
    let severity = mag >= 6 ? 3 : mag >= 5 ? 2 : mag >= 4 ? 1 : 0;
    if (p.alert === 'red' || p.alert === 'orange') severity = 3;
    if (p.tsunami === 1) severity = Math.max(severity, 2);
    return {
      id: 'usgs:' + f.id,
      kind: 'quake', family: 'quake',
      title: p.title || `M ${mag} earthquake`,
      summary: [p.place, p.tsunami === 1 ? 'Tsunami flag set by USGS (check NWS/NOAA tsunami centers)' : '', p.alert ? 'PAGER alert: ' + p.alert : ''].filter(Boolean).join(' · '),
      lat: num(lat), lon: num(lon), at: iso(p.time),
      source: 'USGS', outlet: 'usgs.gov', sourceUrl: safeUrl(p.url), license: 'Public domain (USGS)',
      official: true, severity, magnitude: mag, regions: tag ? [tag] : [],
    };
  }).filter((x) => x.lat !== null && x.at);
}

// ── NWS alerts (public domain). Times: onset/ends = the hazard, never "expires". ──
const NWS_SEV = { Extreme: 3, Severe: 2, Moderate: 1, Minor: 0, Unknown: 0 };
function centroid(geom) {
  if (!geom || !geom.coordinates) return [null, null];
  const ring = geom.type === 'Polygon' ? geom.coordinates[0] : geom.type === 'MultiPolygon' ? geom.coordinates[0][0] : null;
  if (!ring || !ring.length) return [null, null];
  let x = 0, y = 0;
  for (const [lon, lat] of ring) { x += lon; y += lat; }
  return [y / ring.length, x / ring.length];
}
function alertItems(fc, { socalOnly }) {
  const socal = new Set(SOCAL.sameCodes);
  const out = [];
  for (const f of fc.features || []) {
    const p = f.properties || {};
    if (p.status && p.status !== 'Actual') continue;
    const same = (p.geocode && p.geocode.SAME) || [];
    const inSocal = same.some((c) => socal.has(String(c).padStart(6, '0').slice(-6)));
    if (socalOnly && !inSocal) continue;
    const [lat, lon] = centroid(f.geometry);
    out.push({
      id: 'nws:' + (p.id || f.id),
      kind: 'alert', family: 'alert:' + (p.event || ''),
      title: `${p.event || 'NWS alert'}: ${clip(p.areaDesc || '', 110)}`,
      summary: clip(p.headline || '', 220),
      lat, lon, at: iso(p.onset || p.effective || p.sent), ends: iso(p.ends || null),
      source: p.senderName || 'NWS', outlet: 'weather.gov', sourceUrl: safeUrl(p['@id'] || f.id), license: 'Public domain (NWS)',
      official: true, severity: NWS_SEV[p.severity] ?? 0, regions: inSocal ? ['socal', 'us'] : ['us'],
    });
  }
  return out;
}

// ── GDACS (EC JRC; free with attribution) ──
const GDACS_FAMILY = { EQ: 'quake', TC: 'storm', FL: 'flood', VO: 'volcano', WF: 'fire', DR: 'drought', TS: 'tsunami' };
function gdacsItems(xml) {
  return rssItems(xml).map((b) => {
    const type = xmlField(b, 'gdacs:eventtype') || 'UNK';
    const level = (xmlField(b, 'gdacs:alertlevel') || '').toLowerCase();
    const lat = num(xmlField(b, 'geo:lat')), lon = num(xmlField(b, 'geo:long'));
    const id = xmlField(b, 'gdacs:eventid') || xmlField(b, 'guid') || xmlField(b, 'title');
    const episode = xmlField(b, 'gdacs:episodeid');
    return {
      id: 'gdacs:' + type + ':' + id + (episode ? ':' + episode : ''),
      kind: 'hazard', family: GDACS_FAMILY[type] || 'other',
      title: xmlField(b, 'title'),
      summary: clip(xmlField(b, 'description'), 240),
      lat, lon, at: iso(xmlField(b, 'pubDate')) || iso(xmlField(b, 'gdacs:fromdate')),
      source: 'GDACS', outlet: 'gdacs.org', sourceUrl: safeUrl(rssLink(b)), license: 'GDACS (EC JRC), attribution',
      official: true, severity: level === 'red' ? 3 : level === 'orange' ? 2 : 0,
      magnitude: type === 'EQ' ? num((xmlField(b, 'title').match(/M\s?(\d+(\.\d+)?)/i) || [])[1]) : undefined,
    };
  }).filter((x) => x.lat !== null && x.at && x.title);
}

// ── NASA EONET (open, citation) ──
const EONET_FAMILY = { wildfires: 'fire', severeStorms: 'storm', volcanoes: 'volcano', floods: 'flood', landslides: 'landslide', dustHaze: 'smoke' };
function eonetItems(j) {
  return (j.events || []).map((e) => {
    const g = (e.geometry || []).filter((x) => x.type === 'Point').slice(-1)[0];
    if (!g) return null;
    const cat = ((e.categories || [])[0] || {}).id || '';
    const [lon, lat] = g.coordinates || [];
    return {
      id: 'eonet:' + e.id, kind: 'hazard', family: EONET_FAMILY[cat] || 'other',
      title: e.title, summary: [((e.categories || [])[0] || {}).title, g.magnitudeValue ? g.magnitudeValue + ' ' + (g.magnitudeUnit || '') : ''].filter(Boolean).join(' · '),
      lat: num(lat), lon: num(lon), at: iso(g.date),
      source: 'NASA EONET', outlet: 'nasa.gov', sourceUrl: safeUrl(((e.sources || [])[0] || {}).url || e.link), license: 'NASA open data, citation',
      official: true, severity: 0,
    };
  }).filter((x) => x && x.lat !== null && x.at);
}

// ── NIFC WFIGS current wildfires (public) ──
function nifcItems(j) {
  return (j.features || []).map((f) => {
    const a = f.attributes || {}, g = f.geometry || {};
    const acres = num(a.IncidentSize);
    const pct = num(a.PercentContained);
    const where = [a.POOCounty ? a.POOCounty + ' County' : '', (a.POOState || '').replace(/^US-/, '')].filter(Boolean).join(', ');
    return {
      id: 'nifc:' + (a.UniqueFireIdentifier || a.IrwinID || a.IncidentName + ':' + a.FireDiscoveryDateTime),
      kind: 'fire', family: 'fire',
      title: `${a.IncidentName || 'Unnamed'} Fire${acres !== null ? ', ' + Math.round(acres).toLocaleString('en-US') + ' acres' : ''}${pct !== null ? ', ' + pct + '% contained' : ''}`,
      summary: where,
      lat: num(g.y), lon: num(g.x), at: iso(a.FireDiscoveryDateTime),
      source: 'NIFC (WFIGS)', outlet: 'nifc.gov', sourceUrl: 'https://www.nifc.gov/fire-information/nfn', license: 'Public (NIFC)',
      official: true, severity: acres >= 10000 ? 3 : acres >= 1000 ? 2 : acres >= 100 ? 1 : 0,
    };
  }).filter((x) => x.lat !== null && x.at);
}

// ── NOAA SWPC space weather (public domain). Items only when it matters. ──
function swpcItems(kp, flares) {
  const out = [];
  const rows = Array.isArray(kp) ? kp : [];
  // Newer format: array of objects; older: array of arrays with a header row.
  const last = rows.length ? rows[rows.length - 1] : null;
  const kpVal = last ? num(Array.isArray(last) ? last[1] : last.Kp ?? last.kp_index) : null;
  const kpTime = last ? (Array.isArray(last) ? last[0] : last.time_tag) : null;
  if (kpVal !== null && kpVal >= 5) {
    const g = kpVal >= 9 ? 5 : kpVal >= 8 ? 4 : kpVal >= 7 ? 3 : kpVal >= 6 ? 2 : 1;
    out.push({
      id: 'swpc:kp:' + kpTime, kind: 'space', family: 'geomag',
      title: `Geomagnetic storm G${g} (Kp ${kpVal})`, summary: 'NOAA planetary K-index',
      lat: null, lon: null, at: iso(String(kpTime).endsWith('Z') ? kpTime : kpTime + 'Z'),
      source: 'NOAA SWPC', outlet: 'noaa.gov', sourceUrl: 'https://www.swpc.noaa.gov/', license: 'Public domain (NOAA)',
      official: true, severity: g >= 4 ? 3 : g >= 2 ? 2 : 1, regions: ['space'],
    });
  }
  for (const f of Array.isArray(flares) ? flares : []) {
    const cls = String(f.max_class || '');
    if (!/^[MX]/.test(cls)) continue;
    out.push({
      id: 'swpc:flare:' + (f.max_time || f.begin_time), kind: 'space', family: 'flare',
      title: `Solar flare ${cls}`, summary: 'GOES X-ray, peak ' + (f.max_time || ''),
      lat: null, lon: null, at: iso(f.max_time || f.begin_time),
      source: 'NOAA SWPC', outlet: 'noaa.gov', sourceUrl: 'https://www.swpc.noaa.gov/', license: 'Public domain (NOAA)',
      official: true, severity: cls.startsWith('X') ? 3 : 1, regions: ['space'],
    });
  }
  return out;
}

// ── GDELT DOC API (free, citation). Machine-collected: signals only, never official. ──
const GDELT_QUERIES = {
  us: '(shooting OR explosion OR evacuation OR "state of emergency" OR derailment OR "active shooter" OR tornado OR hurricane) sourcecountry:US sourcelang:english',
  mideast: '(Israel OR Gaza OR Iran OR Syria OR Lebanon OR Yemen OR Iraq OR "Red Sea" OR Houthi) (strike OR missile OR attack OR explosion OR ceasefire OR drone) sourcelang:english',
  indopac: '(Taiwan OR "South China Sea" OR "North Korea" OR Philippines OR Japan OR "South Korea" OR Guam) (military OR missile OR drill OR "coast guard" OR earthquake OR typhoon OR tsunami) sourcelang:english',
  space: '("rocket launch" OR SpaceX OR Starship OR "Space Force" OR "solar storm" OR "geomagnetic storm" OR "satellite launch" OR Vandenberg) sourcelang:english',
};
export const GDELT_ROTATION = Object.keys(GDELT_QUERIES);
function gdeltItems(j, preset) {
  return (j.articles || []).map((a) => ({
    id: 'gdelt:' + (a.url || a.title),
    kind: 'news', family: 'news',
    title: clip(a.title || '', 200), summary: '',
    lat: null, lon: null, at: gdeltDate(a.seendate),
    source: a.domain || hostOf(a.url), outlet: (a.domain || hostOf(a.url) || '').replace(/^www\./, ''),
    sourceUrl: safeUrl(a.url), license: 'Headline and link (via GDELT)',
    official: false, severity: 0,
    // The US query matches by outlet country, not by place, so it only hints; the other queries name places.
    regions: preset === 'us' ? [] : [preset], hint: preset === 'us' ? 'us' : undefined,
  })).filter((x) => x.title && x.at && x.sourceUrl);
}

// ── World RSS (headline + link only) ──
export const WORLD_RSS = [
  ['BBC World', 'https://feeds.bbci.co.uk/news/world/rss.xml'],
  ['Al Jazeera', 'https://www.aljazeera.com/xml/rss/all.xml'],
  ['The Guardian', 'https://www.theguardian.com/world/rss'],
  ['NPR World', 'https://feeds.npr.org/1004/rss.xml'],
  ['CNA', 'https://www.channelnewsasia.com/api/v1/rss-outbound-feed?_format=xml'],
  ['Times of Israel', 'https://www.timesofisrael.com/feed/'],
];
function rssNewsItems(xml, name) {
  return rssItems(xml).slice(0, 40).map((b) => {
    const link = safeUrl(rssLink(b));
    const title = xmlField(b, 'title');
    return {
      id: 'rss:' + (link || title),
      kind: 'news', family: 'news',
      title: clip(title, 200), summary: clip(xmlField(b, 'description'), 240),
      lat: null, lon: null, at: iso(xmlField(b, 'pubDate') || xmlField(b, 'published') || xmlField(b, 'updated') || xmlField(b, 'dc:date')),
      source: name, outlet: hostOf(link), sourceUrl: link, license: 'Headline and link',
      official: false, severity: 0,
    };
  }).filter((x) => x.title && x.at && x.sourceUrl);
}


// ── CISA Known Exploited Vulnerabilities (US government work, public domain) ──
// New entries from the last 14 days. dateAdded is a calendar date (no time), read as noon UTC.
function kevItems(j, now = Date.now()) {
  const cutoff = now - 14 * 24 * 3600e3;
  return (j.vulnerabilities || []).map((v) => {
    const at = v.dateAdded ? iso(v.dateAdded + 'T12:00:00Z') : null;
    const ransomware = String(v.knownRansomwareCampaignUse || '').toLowerCase() === 'known';
    const cve = String(v.cveID || '').trim();
    if (!/^CVE-\d{4}-\d{4,}$/.test(cve)) return null;
    return {
      id: 'kev:' + cve,
      kind: 'cyber', family: 'kev',
      title: clip(`CISA adds ${cve}: ${[v.vendorProject, v.product].filter(Boolean).join(' ')}${v.vulnerabilityName ? ' (' + v.vulnerabilityName + ')' : ''}`, 200),
      summary: clip([v.shortDescription, ransomware ? 'Known use in ransomware campaigns.' : '', v.dueDate ? 'Federal fix deadline ' + v.dueDate + '.' : ''].filter(Boolean).join(' '), 260),
      lat: null, lon: null, at,
      source: 'CISA', outlet: 'cisa.gov', sourceUrl: 'https://nvd.nist.gov/vuln/detail/' + cve, license: 'Public domain (CISA)',
      official: true, severity: ransomware ? 2 : 1, regions: ['us'],
    };
  }).filter((x) => x && x.at && new Date(x.at) >= cutoff);
}

// ── The feed table ──
// everyMin: how often the cron runs it. The cron fires every 5 minutes.
const SOCAL_BOX = SOCAL.boxes[0];
export const FEEDS = [
  {
    id: 'usgs-world', label: 'USGS earthquakes (world, M2.5+)', everyMin: 5,
    run: async () => quakeItems(await fetchJSON('https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson'), null),
  },
  {
    id: 'usgs-socal', label: 'USGS earthquakes (SoCal, M2+)', everyMin: 5,
    run: async (now) => {
      const start = new Date(now - 24 * 3600e3).toISOString().slice(0, 19);
      const [w, s, e, n] = SOCAL_BOX;
      return quakeItems(await fetchJSON(`https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&starttime=${start}&minmagnitude=2&minlatitude=${s}&maxlatitude=${n}&minlongitude=${w}&maxlongitude=${e}&orderby=time&limit=200`), 'socal');
    },
  },
  {
    id: 'nws-socal', label: 'NWS alerts (Southern California)', everyMin: 5,
    run: async () => alertItems(await fetchJSON('https://api.weather.gov/alerts/active?area=CA&status=actual', { headers: { Accept: 'application/geo+json' } }), { socalOnly: true }),
  },
  {
    id: 'nws-us', label: 'NWS warnings (US, severe and extreme)', everyMin: 10,
    run: async () => alertItems(await fetchJSON('https://api.weather.gov/alerts/active?status=actual&message_type=alert&severity=Extreme,Severe', { headers: { Accept: 'application/geo+json' }, timeoutMs: 20000 }), { socalOnly: false })
      .filter((x) => /warning|emergency/i.test(x.title)),
  },
  {
    id: 'gdacs', label: 'GDACS disaster alerts', everyMin: 10,
    run: async () => gdacsItems(await fetchText('https://www.gdacs.org/xml/rss.xml')),
  },
  {
    id: 'eonet', label: 'NASA EONET natural events', everyMin: 30,
    run: async () => eonetItems(await fetchJSON('https://eonet.gsfc.nasa.gov/api/v3/events?status=open&days=10&category=wildfires,severeStorms,volcanoes,floods,landslides')),
  },
  {
    id: 'nifc', label: 'NIFC wildfires (US)', everyMin: 10,
    run: async () => {
      const where = "IncidentTypeCategory='WF' AND ContainmentDateTime IS NULL AND (IncidentSize>=100 OR POOState='US-CA')";
      const url = 'https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/WFIGS_Incident_Locations_Current/FeatureServer/0/query?where=' +
        encodeURIComponent(where) + '&outFields=IncidentName,IncidentSize,PercentContained,POOCounty,POOState,FireDiscoveryDateTime,UniqueFireIdentifier&outSR=4326&resultRecordCount=1000&f=json';
      return nifcItems(await fetchJSON(url, { timeoutMs: 20000 }));
    },
  },
  {
    id: 'swpc', label: 'NOAA space weather', everyMin: 15,
    run: async () => {
      const [kp, flares] = await Promise.all([
        fetchJSON('https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json'),
        fetchJSON('https://services.swpc.noaa.gov/json/goes/primary/xray-flares-latest.json').catch(() => []),
      ]);
      return swpcItems(kp, flares);
    },
  },
  {
    // One preset per run, so GDELT sees one request every 5 minutes (its limit is one per 5 s).
    id: 'gdelt', label: 'GDELT news signals', everyMin: 5,
    run: async (now) => {
      const preset = GDELT_ROTATION[Math.floor(now / 300e3) % GDELT_ROTATION.length];
      const q = encodeURIComponent(GDELT_QUERIES[preset]);
      return gdeltItems(await fetchJSON(`https://api.gdeltproject.org/api/v2/doc/doc?query=${q}&mode=artlist&format=json&maxrecords=75&timespan=3h&sort=datedesc`, { timeoutMs: 20000 }), preset);
    },
  },
  {
    id: 'rss-world', label: 'World news headlines (6 outlets)', everyMin: 10,
    run: async () => {
      const results = await Promise.allSettled(WORLD_RSS.map(async ([name, url]) => rssNewsItems(await fetchText(url), name)));
      const ok = results.filter((r) => r.status === 'fulfilled');
      if (!ok.length) throw new Error('all 6 outlets failed');
      return ok.flatMap((r) => r.value);
    },
  },
  {
    id: 'cisa-kev', label: 'CISA exploited vulnerabilities (new, 14 days)', everyMin: 60,
    run: async (now) => kevItems(await fetchJSON('https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json', { timeoutMs: 20000 }), now),
  },
  {
    // A map layer, not items: vessel positions go to the 'ships' snapshot, never into lists, briefs or the digest.
    // Off until the owner adds a free aisstream.io key as the Worker secret AISSTREAM_KEY.
    id: 'ais', label: 'Ships (AIS: LA/Long Beach and coast)', everyMin: 5, needs: 'AISSTREAM_KEY', layer: true,
    run: async (now, env) => collectShips(env, now),
  },
];

// Exported for tests.
export const _parse = { kevItems, quakeItems, alertItems, gdacsItems, eonetItems, nifcItems, swpcItems, gdeltItems, rssNewsItems };
