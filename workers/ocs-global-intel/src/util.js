// Small helpers shared by the feed adapters and the router. No dependencies.

export const UA = 'OCScannerIntelHQ/1.0 (+https://ocscanner.media; global-intel)';

// Fetch with a timeout. Throws on non-2xx so each feed's health records the reason.
export async function fetchText(url, { timeoutMs = 15000, headers = {} } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': UA, ...headers } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.text();
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('timed out after ' + Math.round(timeoutMs / 1000) + ' s');
    throw e;
  } finally {
    clearTimeout(t);
  }
}

export async function fetchJSON(url, opts = {}) {
  const text = await fetchText(url, { ...opts, headers: { Accept: 'application/json', ...(opts.headers || {}) } });
  try { return JSON.parse(text); } catch (e) { throw new Error('not JSON'); }
}

// ── XML/RSS (feeds are simple; a regex reader avoids a parser dependency) ──
const ENTITIES = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&#39;': "'", '&#039;': "'", '&amp;': '&', '&nbsp;': ' ' };
export function decodeEntities(s) {
  return String(s || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&(lt|gt|quot|apos|#0?39|amp|nbsp);/g, (m) => ENTITIES[m] || m);
}
export function stripTags(s) {
  return decodeEntities(String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}
export function xmlField(block, tag) {
  const re = new RegExp('<' + tag.replace(':', '\\:') + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag.replace(':', '\\:') + '>', 'i');
  const m = block.match(re);
  return m ? stripTags(m[1]) : '';
}
export function rssItems(xml) {
  const out = [];
  const re = /<(item|entry)\b[\s\S]*?<\/\1>/gi;
  let m;
  while ((m = re.exec(xml))) out.push(m[0]);
  return out;
}
export function rssLink(block) {
  const plain = xmlField(block, 'link');
  if (plain) return plain;
  const atom = block.match(/<link[^>]*href="([^"]+)"/i);
  return atom ? decodeEntities(atom[1]) : '';
}

// ── Geography ──
export function haversineKm(aLat, aLon, bLat, bLon) {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (bLat - aLat) * rad, dLon = (bLon - aLon) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
export function inBox(lat, lon, [w, s, e, n]) {
  return lat >= s && lat <= n && lon >= w && lon <= e;
}
export const num = (v) => (v === null || v === undefined || v === '' || isNaN(+v) ? null : +v);

// Stable short hash (FNV-1a), used for ids.
export function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}

export function iso(v) {
  if (v === null || v === undefined || v === '') return null;
  const d = typeof v === 'number' ? new Date(v) : new Date(String(v));
  return isNaN(d) ? null : d.toISOString();
}

// GDELT dates look like 20261129T203000Z.
export function gdeltDate(s) {
  const m = String(s || '').match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.000Z` : iso(s);
}

export function hostOf(u) {
  try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; }
}

// Only http(s) links are passed on to the browser.
export function safeUrl(u) {
  try { const x = new URL(u); return x.protocol === 'https:' || x.protocol === 'http:' ? x.toString() : ''; } catch (e) { return ''; }
}

export function clip(s, n) {
  s = String(s || '').trim();
  return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;
}

// NWS alert ids are api.weather.gov addresses (JSON). Link people to the readable page instead:
// forecast.weather.gov/showsigwx.php has the full text of the active alerts for a zone.
// Same rules as alertPage() in IntelHQ's wxcard.js.
const STATE_FIPS = { '01': 'AL', '02': 'AK', '04': 'AZ', '05': 'AR', '06': 'CA', '08': 'CO', '09': 'CT', '10': 'DE', '11': 'DC', '12': 'FL', '13': 'GA', '15': 'HI', '16': 'ID', '17': 'IL', '18': 'IN', '19': 'IA', '20': 'KS', '21': 'KY', '22': 'LA', '23': 'ME', '24': 'MD', '25': 'MA', '26': 'MI', '27': 'MN', '28': 'MS', '29': 'MO', '30': 'MT', '31': 'NE', '32': 'NV', '33': 'NH', '34': 'NJ', '35': 'NM', '36': 'NY', '37': 'NC', '38': 'ND', '39': 'OH', '40': 'OK', '41': 'OR', '42': 'PA', '44': 'RI', '45': 'SC', '46': 'SD', '47': 'TN', '48': 'TX', '49': 'UT', '50': 'VT', '51': 'VA', '53': 'WA', '54': 'WV', '55': 'WI', '56': 'WY', '72': 'PR' };
export function nwsAlertPage(p, lat, lon) {
  const gc = (p && p.geocode) || {};
  const ugc = (gc.UGC || []).map(String);
  const same = (gc.SAME || []).map((s) => String(s).padStart(6, '0').slice(-6));
  const sameC = same.includes('006059') ? '006059' : same[0];
  const ugcC = ugc.find((u) => /^[A-Z]{2}C\d{3}$/.test(u));
  const county = sameC && STATE_FIPS[sameC.slice(1, 3)] ? STATE_FIPS[sameC.slice(1, 3)] + 'C' + sameC.slice(3) : ugcC;
  const zone = ugc.find((u) => /^[A-Z]{2}Z\d{3}$/.test(u));
  if (zone) return `https://forecast.weather.gov/showsigwx.php?warnzone=${zone}${county ? '&warncounty=' + county : ''}`;
  if (typeof lat === 'number' && typeof lon === 'number') return `https://forecast.weather.gov/MapClick.php?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`;
  return 'https://www.weather.gov/alerts';
}
