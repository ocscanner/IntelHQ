/* OC Scanner IntelHQ — branded weather images ("cards") for quick posts.
 *
 * Draws a 1600×900 PNG in the browser: OC Scanner header, the warning name in its NWS hazard
 * colour, a map (our own, plus the latest NEXRAD radar from Iowa Environmental Mesonet and the
 * warning area), key facts, and a credit line. Nothing is uploaded or posted: share-image.js shows
 * the image with Share / Save / Copy caption buttons for a person to use.
 *
 * The map is assets/share-map.json (public-domain Census and Natural Earth data), not Esri tiles:
 * Esri's static map terms don't list social media or news posts as a permitted use without asking.
 *
 * Used by the Briefing, the weather radar, the Weather tab and the Storm Index. Kept separate so the P37 warning bot can reuse the layout and the pure helpers
 * (hazard colours, warning types, captions, map fitting), which also run under Node for tests.
 */
(function (root) {
  'use strict';

  const W = 1600, H = 900;
  const HEAD = 150, FOOT = 74;                    // header and footer bands; the map fills the rest
  const MAP_Y = HEAD, MAP_H = H - HEAD - FOOT;
  const BRAND = { navy: '#0c2d4f', navy2: '#081f38', red: '#e5322d', cream: '#f3e6d3', ink: '#0b1726' };

  // NWS standard hazard colours (weather.gov hazards map).
  const HAZARD_COLORS = {
    'Tornado Warning': '#FF0000', 'Extreme Wind Warning': '#FF8C00', 'Severe Thunderstorm Warning': '#FFA500',
    'Flash Flood Warning': '#8B0000', 'Flash Flood Watch': '#2E8B57', 'Flood Warning': '#00FF00',
    'Flood Advisory': '#00FF7F', 'Flood Watch': '#2E8B57', 'Red Flag Warning': '#FF1493',
    'Fire Weather Watch': '#FFDEAD', 'Fire Warning': '#A0522D', 'High Wind Warning': '#DAA520',
    'High Wind Watch': '#B8860B', 'Wind Advisory': '#D2B48C', 'Excessive Heat Warning': '#C71585',
    'Extreme Heat Warning': '#C71585', 'Excessive Heat Watch': '#800000', 'Extreme Heat Watch': '#800000',
    'Heat Advisory': '#FF7F50', 'Dense Fog Advisory': '#708090', 'Dense Smoke Advisory': '#F0E68C',
    'High Surf Warning': '#228B22', 'High Surf Advisory': '#BA55D3', 'Beach Hazards Statement': '#40E0D0',
    'Rip Current Statement': '#40E0D0', 'Coastal Flood Warning': '#228B22', 'Coastal Flood Advisory': '#7CFC00', 'Coastal Flood Watch': '#66CDAA', 'Coastal Flood Statement': '#6B8E23',
    'Tsunami Warning': '#FD6347', 'Tsunami Advisory': '#D2691E', 'Winter Storm Warning': '#FF69B4',
    'Winter Weather Advisory': '#7B68EE', 'Frost Advisory': '#6495ED', 'Freeze Warning': '#483D8B',
    'Air Quality Alert': '#808080', 'Special Weather Statement': '#FFE4B5', 'Lake Wind Advisory': '#D2B48C',
    'Winter Storm Watch': '#4682B4', 'Blizzard Warning': '#FF4500', 'Freeze Watch': '#00FFFF', 'Hazardous Seas Warning': '#D8BFD8',
    'Blowing Dust Advisory': '#BDB76B', 'Small Craft Advisory': '#D8BFD8', 'Gale Warning': '#DDA0DD',
  };
  const FALLBACK_COLOR = '#00B4FF';
  function hazardColor(event) { return HAZARD_COLORS[event] || FALLBACK_COLOR; }

  // Which template a warning uses: decides the facts shown and whether radar matters.
  function warningType(event) {
    const e = String(event || '').toLowerCase();
    if (/red flag|fire weather|fire warning/.test(e)) return 'fire';
    if (/wind|dust/.test(e)) return 'wind';
    if (/heat/.test(e)) return 'heat';
    if (/surf|rip current|beach|coastal|tsunami|marine|small craft|gale/.test(e)) return 'coast';   // before "flood": Coastal Flood …
    if (/flood|thunderstorm|tornado|rain|winter|snow/.test(e)) return 'rain';
    if (/fog|smoke/.test(e)) return 'fog';
    return 'other';
  }

  // Readable text on a coloured band.
  function textOn(hex) {
    const n = parseInt(String(hex).replace('#', ''), 16);
    const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return lum > 0.6 ? BRAND.ink : '#ffffff';
  }

  const TZ = 'America/Los_Angeles';
  const dayClock = (t) => new Date(t).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: TZ });
  const dateClock = (t) => new Date(t).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: TZ });
  // When the hazard itself runs. NWS "expires" is only when the message expires (often hours
  // before the event even starts), so "ends" wins; "onset" is shown when it is still ahead.
  function alertTiming(p, now) {
    const t = now === undefined ? Date.now() : now;
    const end = p.ends || p.expires || null;
    const start = p.onset && new Date(p.onset).getTime() > t + 15 * 60e3 ? p.onset : null;
    return { start, end };
  }
  function timingText(p, now) {
    const { start, end } = alertTiming(p, now);
    if (start && end) return `from ${dateClock(start)} until ${dateClock(end)}`;
    if (start) return `starting ${dateClock(start)}`;
    if (end) return `until ${dateClock(end)}`;
    return '';
  }
  const clock = (t) => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: TZ });

  // "Orange County Coastal Areas; Orange County Inland Areas; …" → short list for captions.
  function shortAreas(areaDesc, max) {
    const parts = String(areaDesc || '').split(';').map((s) => s.trim()).filter(Boolean);
    const n = max || 3;
    if (parts.length <= n) return parts.join(', ');
    return parts.slice(0, n).join(', ') + ' and ' + (parts.length - n) + ' more';
  }
  function office(senderName) {
    const s = String(senderName || '').replace(/^NWS\s+/i, '').trim();
    return s ? 'NWS ' + s : 'National Weather Service';
  }

  // Caption for X (≤ 280 characters). Facts only from the NWS alert; nothing added or reworded.
  function alertCaption(p, tags, now) {
    const when = timingText(p, now);
    const head = `${p.event} for ${shortAreas(p.areaDesc, 3)}${when ? ' ' + when : ''}.`;
    const src = `Source: ${office(p.senderName)}`;
    const tail = tags === undefined ? '#OCWeather' : tags;
    let text = [head, src, tail].filter(Boolean).join('\n');
    if (text.length > 280) text = [`${p.event} for ${shortAreas(p.areaDesc, 1)}${when ? ' ' + when : ''}.`, src, tail].filter(Boolean).join('\n');
    return text.slice(0, 280);
  }
  function fireCaption(f) {
    const size = f.acres ? `${Math.round(f.acres).toLocaleString('en-US')} acres` : 'size not yet reported';
    const pct = f.pct !== null && f.pct !== undefined ? `${Math.round(f.pct)}% contained` : 'containment not yet reported';
    return `${f.name} fire${f.county ? ', ' + f.county + ' County' : ''}: ${size}, ${pct}.\nSource: NIFC incident data\n#OCFire`;
  }
  function stormCaption(s) {
    const label = s.status === 'crit' ? 'Critical' : s.status === 'warn' ? 'Elevated' : 'Normal';
    const peak = s.peak && s.peak.gust ? ` Peak gust ${Math.round(s.peak.gust)} mph at ${s.peak.name}.` : '';
    const make = (al) => `OC Storm Index: ${label}. ${s.crit} critical and ${s.warn} elevated of ${s.total} weather stations.${peak}${al}\nSource: NWS/FAA stations via Iowa Environmental Mesonet\n#OCWeather`;
    const names = uniq(s.alerts || []);
    const full = make(names.length ? ` NWS alerts: ${names.join(', ')}.` : '');
    return full.length <= 280 ? full : make(` ${names.length} kinds of NWS alert in effect.`).slice(0, 280);
  }
  const uniq = (a) => [...new Set(a.filter(Boolean))];

  // Alerts on one map, grouped by kind. alerts: [{event, geoms, color, onset, ends, expires}].
  // Each kind becomes a colour chip, so nothing drawn on the map goes unexplained.
  function groupAlerts(alerts, now) {
    const kinds = new Map();
    for (const a of alerts || []) {
      const { start, end } = alertTiming(a, now);
      const k = kinds.get(a.event) || { event: a.event, color: HAZARD_COLORS[a.event] || a.color || FALLBACK_COLOR, geoms: [], times: new Set(), count: 0 };
      k.geoms.push(...a.geoms); k.count++;
      k.times.add(start ? 'Starts ' + dateClock(start) : end ? 'Until ' + dateClock(end) : 'In effect');
      kinds.set(a.event, k);
    }
    return [...kinds.values()].map((k) => Object.assign(k, { when: k.times.size === 1 ? [...k.times][0] : `${k.count} alerts, times vary` }));
  }
  const alertChips = (kinds) => kinds.map((k) => ({ label: k.event, value: k.when, color: k.color }));
  const alertAreas = (kinds) => kinds.flatMap((k) => k.geoms.map((geom) => ({ geom, color: k.color })));

  // Fires worth a label on a published image: 10+ acres, or a named new one in Orange County. The live
  // feed also lists tiny unsized calls under dispatch numbers ("LAC-472699"), which would only confuse.
  const mapFires = (fires) => (fires || []).filter((f) => (f.acres || 0) >= 10 || (/^orange$/i.test(f.county || '') && !/\d{4,}/.test(f.name || '')));

  // ── Radar image: names and caption ───────────────────────────────────────
  // What the radar map is showing, from its bounds [w,s,e,n].
  function placeName(b) {
    const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
    const near = cx > OC_BBOX[0] && cx < OC_BBOX[2] && cy > OC_BBOX[1] && cy < OC_BBOX[3];
    if (near && b[2] - b[0] < 2.6) return 'Orange County';
    if (cx > SOCAL_BBOX[0] && cx < SOCAL_BBOX[2] && cy > SOCAL_BBOX[1] && cy < SOCAL_BBOX[3]) return 'Southern California';
    return 'Regional';
  }
  function radarCaption(r) {
    const src = 'Source: NWS radar via Iowa Environmental Mesonet\n#' + (r.place === 'Orange County' ? 'OCWeather' : 'CAwx');
    const what = `${r.place} ${r.velocity ? 'radar (storm-relative velocity)' : 'radar'}${r.time ? ' at ' + dateClock(r.time) : ''}.`;
    const names = uniq(r.alerts || []);
    for (let n = names.length; n > 0; n--) {
      const more = names.length - n;
      const t = `${what} NWS alerts on the map: ${names.slice(0, n).join(', ')}${more ? ` and ${more} more` : ''}.\n${src}`;
      if (t.length <= 280) return t;
    }
    return `${what}\n${src}`;
  }

  // ── 7-day forecast (NWS day/night periods → days) ────────────────────────
  function forecastDays(periods) {
    const days = [], by = {};
    for (const p of periods || []) {
      const k = String(p.startTime).slice(0, 10);               // the forecast's own local date
      if (!by[k]) { by[k] = { date: k, day: null, night: null }; days.push(by[k]); }
      by[k][p.isDaytime ? 'day' : 'night'] = p;
    }
    return days.slice(0, 7).map((d, i) => {
      const both = [d.day, d.night].filter(Boolean), main = d.day || d.night;
      const pop = (p) => (p && p.probabilityOfPrecipitation && typeof p.probabilityOfPrecipitation.value === 'number' ? p.probabilityOfPrecipitation.value : null);
      const rain = pop(main), later = d.day ? pop(d.night) : null;
      const winds = both.flatMap((p) => (String(p.windSpeed || '').match(/\d+/g) || []).map(Number));
      const noon = new Date(d.date + 'T12:00:00Z');
      return {
        label: i === 0 ? (d.day ? 'Today' : 'Tonight') : noon.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }),
        date: noon.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }),
        hi: d.day ? d.day.temperature : null, lo: d.night ? d.night.temperature : null,
        rain, rainNight: later !== null && later >= 15 && later - (rain || 0) >= 20 ? later : null,     // a much wetter night gets its own number
        wind: winds.length ? Math.max(...winds) : null,
        sky: main.shortForecast || '', icon: skyIcon(main.shortForecast, !d.day),
      };
    });
  }
  function skyIcon(text, night) {
    const t = String(text || '').toLowerCase();                       // "Mostly Sunny then Chance Rain" shows as rain
    if (/thunder|t-storm/.test(t)) return 'storm';
    if (/snow|flurr|sleet|ice/.test(t)) return 'snow';
    if (/rain|shower|drizzle/.test(t)) return 'rain';
    if (/fog|haze|smoke|mist/.test(t)) return 'fog';
    if (/overcast|^cloudy|mostly cloudy/.test(t)) return 'cloud';
    if (/partly|cloud/.test(t)) return night ? 'partnight' : 'part';
    return night ? 'moon' : 'sun';
  }
  function forecastCaption(place, days) {
    const line = (d) => `${d.label}: ${d.sky}${d.hi !== null ? `, high ${d.hi}°` : ''}${d.lo !== null ? `, low ${d.lo}°` : ''}${d.rain >= 15 ? `, rain ${d.rain}%` : ''}${d.rainNight !== null ? `, rain at night ${d.rainNight}%` : ''}`;
    for (let n = 3; n > 0; n--) {
      const t = [`${place} forecast`, ...days.slice(0, n).map(line), 'Source: National Weather Service', '#OCWeather'].join('\n');
      if (t.length <= 280) return t;
    }
    return `${place} 7-day forecast\nSource: National Weather Service\n#OCWeather`;
  }

  // ── Map maths (Web Mercator, 256 px tiles) ───────────────────────────────
  const lon2x = (lon, z) => ((lon + 180) / 360) * 256 * Math.pow(2, z);
  const lat2y = (lat, z) => {
    const r = (lat * Math.PI) / 180;
    return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 256 * Math.pow(2, z);
  };
  // Zoom (not always whole) that fits bbox [w,s,e,n] in w×h pixels with padding.
  function fitView(bbox, w, h, opts) {
    const o = Object.assign({ minZ: 6, maxZ: 11, pad: 0.12 }, opts);
    const [west, south, east, north] = bbox;
    const bw = lon2x(east, 0) - lon2x(west, 0), bh = lat2y(south, 0) - lat2y(north, 0), room = 1 - 2 * o.pad;
    const z = Math.max(o.minZ, Math.min(o.maxZ, Math.log2(Math.min((w * room) / bw, (h * room) / bh))));
    const cx = (lon2x(west, z) + lon2x(east, z)) / 2, cy = (lat2y(north, z) + lat2y(south, z)) / 2;
    return { z, left: cx - w / 2, top: cy - h / 2, w, h };
  }
  function bboxOf(geoms) {
    let w = 180, s = 90, e = -180, n = -90, any = false;
    const walk = (c) => {
      if (typeof c[0] === 'number') { any = true; w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]); return; }
      c.forEach(walk);
    };
    geoms.filter(Boolean).forEach((g) => { if (g.coordinates) walk(g.coordinates); else if (g.geometries) g.geometries.forEach((x) => x && x.coordinates && walk(x.coordinates)); });
    return any ? [w, s, e, n] : null;
  }
  // Keep views sensible: at least ~OC-sized, never wider than SoCal.
  const OC_BBOX = [-118.13, 33.38, -117.41, 33.95];
  const SOCAL_BBOX = [-120.7, 32.5, -114.1, 35.8];
  const MAP_AREA = [-124.5, 31.6, -111, 38.4];     // the furthest a radar image can go and still sit on our map
  function clampBbox(b, limit) {
    if (!b) return OC_BBOX.slice();
    const lim = limit || SOCAL_BBOX;
    let [w, s, e, n] = b;
    w = Math.max(w, lim[0]); s = Math.max(s, lim[1]); e = Math.min(e, lim[2]); n = Math.min(n, lim[3]);
    if (e <= w || n <= s) return OC_BBOX.slice();
    const minW = 0.5, minH = 0.35;
    if (e - w < minW) { const c = (e + w) / 2; w = c - minW / 2; e = c + minW / 2; }
    if (n - s < minH) { const c = (n + s) / 2; s = c - minH / 2; n = c + minH / 2; }
    return [w, s, e, n];
  }

  const pure = { W, H, alertTiming, timingText, dateClock, HAZARD_COLORS, hazardColor, warningType, textOn, shortAreas, office, alertCaption, fireCaption, stormCaption, placeName, mapFires, groupAlerts, radarCaption, forecastDays, forecastCaption, skyIcon, fitView, bboxOf, clampBbox, lon2x, lat2y, OC_BBOX, MAP_AREA };

  // Node (tests) stops here.
  if (typeof document === 'undefined') { if (typeof module !== 'undefined') module.exports = pure; return; }

  // ── Browser drawing ──────────────────────────────────────────────────────
  // Paths follow this file, so pages in subfolders (conditions/) find the same assets.
  const HERE = (document.currentScript && document.currentScript.src) || location.href;
  const asset = (p) => new URL(p, HERE).href;
  const MOSAIC = 'https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/nexrad-n0q-900913/{z}/{x}/{y}.png';

  function loadImg(url, ms) {
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      const t = setTimeout(() => { img.src = ''; resolve(null); }, ms || 10000);
      img.onload = () => { clearTimeout(t); resolve(img); };
      img.onerror = () => { clearTimeout(t); resolve(null); };
      img.src = url;
    });
  }
  async function getJSON(url, ms) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms || 10000);
    try {
      const r = await fetch(url, { signal: ctl.signal, headers: { Accept: 'application/geo+json, application/json' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally { clearTimeout(t); }
  }

  // Draws radar tiles; returns how many loaded (so missing radar can be reported). Tiles only come in
  // whole zooms, so they're put together at the nearest one and scaled to the map.
  async function drawTiles(ctx, view, template, alpha, bust) {
    const z = Math.max(5, Math.min(12, Math.round(view.z))), k = Math.pow(2, view.z - z), n = Math.pow(2, z);
    const left = view.left / k, top = view.top / k, w = view.w / k, h = view.h / k;
    const x0 = Math.floor(left / 256), x1 = Math.floor((left + w) / 256);
    const y0 = Math.max(0, Math.floor(top / 256)), y1 = Math.min(n - 1, Math.floor((top + h) / 256));
    const jobs = [];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const url = template.replace('{z}', z).replace('{x}', ((x % n) + n) % n).replace('{y}', y);
      jobs.push(loadImg(url + (url.includes('?') ? '&' : '?') + bust).then((img) => ({ img, x, y })));
    }
    const tiles = await Promise.all(jobs);
    const sheet = document.createElement('canvas');
    sheet.width = (x1 - x0 + 1) * 256; sheet.height = (y1 - y0 + 1) * 256;
    const sc = sheet.getContext('2d');
    let ok = 0;
    for (const t of tiles) if (t.img) { ok++; sc.drawImage(t.img, (t.x - x0) * 256, (t.y - y0) * 256, 256, 256); }
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.drawImage(sheet, x0 * 256 * k - view.left, MAP_Y + y0 * 256 * k - view.top, sheet.width * k, sheet.height * k);
    ctx.restore();
    return { ok, total: tiles.length };
  }

  // ── Our own map (assets/share-map.json, public domain) ───────────────────
  const MAPC = { water: '#0d1a27', land: '#1f2c38', county: '#3d5163', state: '#6b8296', oc: '#a9bfce', major: '#4f6679', minor: '#374a5a', city: '#e3edf4', region: '#8fa6b8' };
  // [name, lon, lat, smallest zoom it shows at]; earlier names win when two would overlap.
  const CITIES = [
    ['Los Angeles', -118.244, 34.052, 5], ['San Diego', -117.165, 32.716, 5], ['Las Vegas', -115.137, 36.175, 5], ['Phoenix', -112.074, 33.448, 5],
    ['Santa Ana', -117.868, 33.746, 8], ['Palm Springs', -116.545, 33.83, 6.5], ['Santa Barbara', -119.698, 34.421, 6], ['Bakersfield', -119.019, 35.373, 6],
    ['Riverside', -117.396, 33.953, 7.5], ['San Luis Obispo', -120.66, 35.283, 6.5], ['Fresno', -119.772, 36.748, 5], ['Barstow', -117.023, 34.899, 7],
    ['Long Beach', -118.189, 33.767, 8.5], ['San Clemente', -117.612, 33.427, 8], ['Oceanside', -117.379, 33.196, 8], ['Irvine', -117.823, 33.669, 9],
    ['Anaheim', -117.915, 33.835, 9], ['Huntington Beach', -117.999, 33.66, 9.3], ['Yuma', -114.624, 32.725, 6], ['Tijuana', -117.004, 32.503, 7.5],
    ['San Bernardino', -117.29, 34.108, 8], ['Lancaster', -118.137, 34.698, 7.5], ['Oxnard', -119.177, 34.197, 7.5], ['Temecula', -117.148, 33.494, 8.5],
    ['Laguna Beach', -117.783, 33.542, 9.3], ['Mission Viejo', -117.672, 33.6, 9.3], ['Fullerton', -117.925, 33.87, 9.6], ['Newport Beach', -117.929, 33.619, 9.8],
    ['Victorville', -117.291, 34.536, 7.5], ['El Centro', -115.563, 32.792, 7], ['Needles', -114.614, 34.848, 6.5], ['Escondido', -117.086, 33.119, 8.5],
    ['Corona', -117.566, 33.875, 9], ['Pasadena', -118.145, 34.148, 8.8], ['Santa Monica', -118.491, 34.019, 8.8], ['Dana Point', -117.698, 33.467, 10],
    ['Yorba Linda', -117.813, 33.889, 9.8], ['Garden Grove', -117.941, 33.774, 10], ['Costa Mesa', -117.919, 33.641, 10.2], ['Lake Forest', -117.689, 33.647, 10.2],
    ['Seal Beach', -118.105, 33.741, 10], ['Lake Elsinore', -117.327, 33.668, 9], ['Hemet', -116.973, 33.748, 9], ['Ontario', -117.651, 34.063, 9],
    ['Pomona', -117.752, 34.055, 9.5], ['Torrance', -118.341, 33.836, 9.3], ['Carlsbad', -117.351, 33.158, 9.3], ['Santa Clarita', -118.543, 34.392, 8.5],
    ['Santa Maria', -120.436, 34.953, 7.5], ['Big Bear Lake', -116.911, 34.244, 8.5], ['Avalon', -118.328, 33.343, 8.5], ['Ridgecrest', -117.671, 35.622, 7],
    ['Bishop', -118.395, 37.364, 6], ['San Jose', -121.895, 37.339, 5], ['San Francisco', -122.419, 37.775, 5], ['Flagstaff', -111.651, 35.198, 5.5],
    ['Kingman', -114.053, 35.189, 6.5], ['Lake Havasu City', -114.322, 34.484, 7],
  ];
  // Highways that get a number, and the box [w,s,e,n] each may be labelled in. The boxes keep a
  // mislabelled stretch in the road data (part of the 210 is tagged 215) off a published map.
  const SHIELDS = {
    5: [-119, 32.5, -117, 34.8], 405: [-118.5, 33.6, -117.7, 34.3], 101: [-120.7, 34, -118.2, 35.7], 10: [-118.5, 33.4, -114.4, 34.15],
    15: [-117.6, 32.6, -115, 36], 91: [-118.3, 33.8, -117.35, 34], 55: [-117.95, 33.6, -117.8, 33.87], 57: [-117.95, 33.77, -117.75, 34.13],
    22: [-118.1, 33.74, -117.83, 33.8], 73: [-117.95, 33.53, -117.65, 33.7], 60: [-118.25, 33.9, -117, 34.1], 71: [-117.8, 33.86, -117.55, 34.1],
    605: [-118.15, 33.75, -117.9, 34.15], 710: [-118.25, 33.75, -118.1, 34.1], 110: [-118.35, 33.7, -118.1, 34.17], 105: [-118.45, 33.88, -118.05, 33.96],
    210: [-118.5, 34.08, -117.15, 34.35], 215: [-117.4, 33.5, -117.1, 34.3], 8: [-117.25, 32.6, -114.4, 32.95], 14: [-118.6, 34.3, -117.8, 36], 78: [-117.4, 33, -116.9, 33.25],
  };
  let mapData = null;
  function loadMap() {
    if (!mapData) { mapData = getJSON(asset('assets/share-map.json?v=1'), 20000); mapData.catch(() => { mapData = null; }); }
    return mapData.catch(() => { throw new Error('the map didn\'t load'); });
  }
  function strokeLines(ctx, view, lines, color, width) {
    ctx.beginPath();
    for (const l of lines) l.forEach(([lon, lat], i) => { const [x, y] = px(view, lon, lat); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.stroke();
  }
  function drawLand(ctx, view, map) {
    ctx.fillStyle = MAPC.water; ctx.fillRect(0, MAP_Y, W, MAP_H);
    ctx.beginPath(); map.states.forEach((s) => tracePolys(ctx, view, { type: 'MultiPolygon', coordinates: s.c }));
    ctx.fillStyle = MAPC.land; ctx.fill('evenodd');
    ctx.strokeStyle = MAPC.land; ctx.lineWidth = 1; ctx.stroke();          // hides hairlines between states
    const roads = map.roads.filter((r) => r.k <= (view.z >= 9 ? 9 : view.z >= 8 ? 7 : 5));
    strokeLines(ctx, view, roads.filter((r) => !r.m).map((r) => r.c), MAPC.minor, 2);
    strokeLines(ctx, view, roads.filter((r) => r.m).map((r) => r.c), MAPC.major, view.z >= 9 ? 4 : 2.5);
  }
  // Borders go over the radar so the county is still readable in heavy rain.
  function drawBorders(ctx, view, map) {
    const lines = (list) => list.flatMap((a) => a.c.flat());
    strokeLines(ctx, view, lines(map.counties), MAPC.county, 1.5);
    strokeLines(ctx, view, lines(map.states), MAPC.state, 2);
    if (view.z >= 7.3) strokeLines(ctx, view, lines(map.counties.filter((c) => c.id === '06059')), MAPC.oc, 3);
  }
  // City names and highway numbers, skipping any that would overlap something already placed.
  function drawLabels(ctx, view, map, taken) {
    const free = (r) => !taken.some((t) => r[0] < t[2] && r[2] > t[0] && r[1] < t[3] && r[3] > t[1]);
    const inMap = (r) => r[0] >= 6 && r[2] <= W - 6 && r[1] >= MAP_Y + 6 && r[3] <= MAP_Y + MAP_H - 6;
    ctx.save(); ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
    for (const [name, lon, lat, minZ] of CITIES) {
      if (view.z < minZ) continue;
      const [x, y] = px(view, lon, lat);
      ctx.font = `600 ${minZ <= 8 ? 27 : 23}px ${F.body}`;
      const tw = ctx.measureText(name).width;
      const spot = [[x + 9, x + 13 + tw], [x - 13 - tw, x - 9]].map(([l, r]) => [l, y - 15, r, y + 15]).find((r) => inMap(r) && free([Math.min(r[0], x - 5), r[1], Math.max(r[2], x + 5), r[3]]));
      if (!spot) continue;
      taken.push([Math.min(spot[0], x - 5), spot[1], Math.max(spot[2], x + 5), spot[3]]);
      ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fillStyle = MAPC.city; ctx.fill();
      ctx.strokeStyle = 'rgba(6,14,24,.9)'; ctx.lineWidth = 5; ctx.strokeText(name, spot[0] + 2, y);
      ctx.fillStyle = MAPC.city; ctx.fillText(name, spot[0] + 2, y);
    }
    if (view.z >= 8.5) {
      const done = new Set();
      ctx.font = `700 18px ${F.body}`; ctx.textAlign = 'center';
      for (const r of map.roads.filter((x) => x.m && SHIELDS[x.n]).sort((a, b) => a.k - b.k || b.c.length - a.c.length)) {
        if (done.has(r.n)) continue;
        const w = ctx.measureText(r.n).width / 2 + 7;
        const [bw, bs, be, bn] = SHIELDS[r.n];
        const at = r.c.filter(([lon, lat]) => lon > bw && lon < be && lat > bs && lat < bn).map(([lon, lat]) => px(view, lon, lat)).filter(([x, y]) => { const b = [x - w - 4, y - 16, x + w + 4, y + 16]; return inMap(b) && free(b); });
        if (!at.length) continue;
        const [x, y] = at[at.length >> 1];
        done.add(r.n); taken.push([x - w - 4, y - 16, x + w + 4, y + 16]);
        ctx.fillStyle = '#2b3f50'; roundRect(ctx, x - w, y - 12, w * 2, 24, 5); ctx.fill();
        ctx.strokeStyle = MAPC.region; ctx.lineWidth = 1.5; ctx.stroke();
        ctx.fillStyle = MAPC.city; ctx.fillText(r.n, x, y + 1);
      }
    }
    ctx.restore();
  }

  const px = (view, lon, lat) => [lon2x(lon, view.z) - view.left, MAP_Y + lat2y(lat, view.z) - view.top];

  function tracePolys(ctx, view, geom) {
    const ring = (r) => r.forEach(([lon, lat], i) => { const [x, y] = px(view, lon, lat); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
    const poly = (p) => p.forEach((r) => { ring(r); ctx.closePath(); });
    if (!geom) return;
    if (geom.type === 'Polygon') poly(geom.coordinates);
    else if (geom.type === 'MultiPolygon') geom.coordinates.forEach(poly);
    else if (geom.type === 'GeometryCollection') geom.geometries.forEach((g) => tracePolys(ctx, view, g));
  }
  function drawShapes(ctx, view, geoms, color, fill) {
    if (!geoms.length) return;
    ctx.save();
    ctx.beginPath();
    geoms.forEach((g) => tracePolys(ctx, view, g));
    ctx.fillStyle = color; ctx.globalAlpha = fill || 0.26; ctx.fill('evenodd');
    ctx.globalAlpha = 1; ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(0,0,0,.55)'; ctx.lineWidth = 7; ctx.stroke();
    ctx.strokeStyle = color; ctx.lineWidth = 3.5; ctx.stroke();
    ctx.restore();
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function fitText(ctx, text, maxW, size, weight, family) {
    let s = size;
    do { ctx.font = `${weight} ${s}px ${family}`; s -= 2; } while (ctx.measureText(text).width > maxW && s > 18);
    return ctx.font;
  }
  function wrap(ctx, text, maxW) {
    const words = String(text).split(/\s+/); const lines = []; let line = '';
    for (const w of words) { const t = line ? line + ' ' + w : w; if (ctx.measureText(t).width > maxW && line) { lines.push(line); line = w; } else line = t; }
    if (line) lines.push(line);
    return lines;
  }

  let logoImg = null;
  async function logo() {
    if (logoImg) return logoImg;
    logoImg = await loadImg(asset('assets/oc-scanner-logo.png'), 8000);
    return logoImg;
  }
  async function fontsReady() {
    try {
      await Promise.all(['700 64px Rajdhani', '600 30px "Barlow Condensed"', '700 30px "Barlow Condensed"', '400 22px "Share Tech Mono"'].map((f) => document.fonts.load(f)));
    } catch (e) { /* system fonts are fine */ }
  }
  const F = { head: 'Rajdhani, "Barlow Condensed", system-ui, sans-serif', body: '"Barlow Condensed", system-ui, sans-serif', mono: '"Share Tech Mono", ui-monospace, monospace' };

  async function radarTime() {
    try {
      const j = await getJSON('https://mesonet.agron.iastate.edu/data/gis/images/4326/USCOMP/n0q_0.json', 6000);
      return j && j.meta && j.meta.valid ? j.meta.valid : null;
    } catch (e) { return null; }
  }

  /* spec: { color, kicker, title, subtitle, bbox, shapes:[geojson], points:[{lon,lat,label,color,big}],
             facts:[[label,value]], chips:[{label,value,color}], credit, limit, pad,
             areas:[{geom,color}] (shapes with their own colours),
             radar: false, or nothing for the latest mosaic, or {tiles, time, velocity, label} for one radar picture } */
  async function render(spec) {
    await fontsReady();
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d');
    const color = spec.color || FALLBACK_COLOR;

    // Map
    const map = await loadMap();
    const view = fitView(clampBbox(spec.bbox, spec.limit), W, MAP_H, { maxZ: spec.maxZ || 11, pad: spec.pad === undefined ? 0.12 : spec.pad });
    ctx.save(); ctx.beginPath(); ctx.rect(0, MAP_Y, W, MAP_H); ctx.clip();
    drawLand(ctx, view, map);
    let radar = null, radarAt = null;
    const given = spec.radar && spec.radar.tiles ? spec.radar : null;
    if (spec.radar !== false) {
      const bust = 'img=' + Math.floor(Date.now() / 300000);            // new radar every 5 min
      [radar, radarAt] = await Promise.all([drawTiles(ctx, view, given ? given.tiles : MOSAIC, 0.85, bust), given ? given.time : radarTime()]);
    }
    drawBorders(ctx, view, map);
    drawShapes(ctx, view, spec.shapes || [], color);
    (spec.areas || []).forEach((a) => drawShapes(ctx, view, [a.geom], a.color, 0.12));   // light, so a green alert isn't read as rain
    const taken = [];                                                    // boxes labels must stay out of
    for (const p of spec.points || []) {
      const [x, y] = px(view, p.lon, p.lat);
      if (x < -20 || x > W + 20 || y < MAP_Y - 20 || y > MAP_Y + MAP_H + 20) continue;
      const r = p.big ? 16 : 9;
      ctx.beginPath(); ctx.arc(x, y, r + 4, 0, Math.PI * 2); ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fill();
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = p.color || color; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke();
      if (p.label) {
        ctx.font = `700 ${p.big ? 30 : 22}px ${F.body}`;
        const tw = ctx.measureText(p.label).width;
        const lx = Math.min(W - tw - 26, x + r + 10), ly = y - (p.big ? 22 : 16);
        ctx.fillStyle = 'rgba(8,16,26,.82)'; roundRect(ctx, lx - 8, ly, tw + 16, p.big ? 40 : 32, 6); ctx.fill();
        ctx.fillStyle = '#fff'; ctx.textBaseline = 'top'; ctx.fillText(p.label, lx, ly + (p.big ? 5 : 4));
        taken.push([lx - 8, ly, lx + tw + 8, ly + (p.big ? 40 : 32)]);
      }
      taken.push([x - r - 4, y - r - 4, x + r + 4, y + r + 4]);
    }
    ctx.restore();

    // Facts panel (bottom-left of the map)
    const facts = (spec.facts || []).filter((f) => f && f[1]);
    const chips = spec.chips || [];
    if (facts.length || chips.length) {
      const pw = 560, lineH = 34;
      ctx.font = `600 28px ${F.body}`;                                  // the size they're drawn at
      const factLines = facts.map(([k, v]) => {
        const all = wrap(ctx, v, pw - 190), lines = all.slice(0, 3);
        if (all.length > 3) lines[2] = lines[2].replace(/[\s,]+$/, '') + ' …';
        return { k, lines };
      });
      const ph = 28 + factLines.reduce((n, f) => n + f.lines.length * lineH + 6, 0) + (chips.length ? 20 + Math.ceil(chips.length / 2) * 66 : 0);
      const pxL = 28, pyT = MAP_Y + MAP_H - ph - 26;
      taken.push([pxL - 6, pyT - 6, pxL + pw + 6, MAP_Y + MAP_H]);
      ctx.fillStyle = 'rgba(6,14,24,.86)'; roundRect(ctx, pxL, pyT, pw, ph, 14); ctx.fill();
      ctx.fillStyle = color; ctx.fillRect(pxL, pyT + 14, 6, ph - 28);
      let y = pyT + 20;
      ctx.textBaseline = 'top';
      for (const f of factLines) {
        ctx.font = `700 22px ${F.mono}`; ctx.fillStyle = '#9fb7c8'; ctx.fillText(String(f.k).toUpperCase(), pxL + 26, y + 5);
        ctx.font = `600 28px ${F.body}`; ctx.fillStyle = '#fff';
        f.lines.forEach((l, i) => ctx.fillText(l, pxL + 170, y + i * lineH));
        y += f.lines.length * lineH + 6;
      }
      if (chips.length) {
        y += 12;
        chips.slice(0, 6).forEach((c, i) => {
          const cx = pxL + 26 + (i % 2) * 262, cy = y + Math.floor(i / 2) * 66;
          ctx.fillStyle = 'rgba(255,255,255,.07)'; roundRect(ctx, cx, cy, 246, 56, 8); ctx.fill();
          ctx.fillStyle = c.color || color; ctx.fillRect(cx, cy, 5, 56);
          ctx.font = fitText(ctx, c.label, 222, 19, 600, F.body); ctx.fillStyle = '#b8cddb'; ctx.fillText(c.label, cx + 16, cy + 6);
          ctx.font = fitText(ctx, c.value, 222, 26, 700, F.body); ctx.fillStyle = '#fff'; ctx.fillText(c.value, cx + 16, cy + 26);
        });
      }
    }

    // Radar legend + time (bottom-right of the map)
    if (radar && radar.ok) {
      const lx = W - 360, ly = MAP_Y + MAP_H - 70;
      ctx.fillStyle = 'rgba(6,14,24,.86)'; roundRect(ctx, lx - 16, ly - 14, 348, 62, 10); ctx.fill();
      taken.push([lx - 22, ly - 20, W, MAP_Y + MAP_H]);
      const vel = given && given.velocity;
      const stops = vel ? ['#00e000', '#00a800', '#007a00', '#2c5a2c', '#404040', '#6a2020', '#8b0000', '#c81010', '#ff2020']
        : ['#04e9e7', '#019ff4', '#02fd02', '#01c501', '#fdf802', '#fd9500', '#fd0000', '#bc0000', '#f800fd'];
      stops.forEach((c, i) => { ctx.fillStyle = c; ctx.fillRect(lx + i * (vel ? 20 : 24), ly + 22, vel ? 20 : 24, 12); });
      ctx.font = `600 18px ${F.body}`; ctx.fillStyle = '#cfe0ea'; ctx.textBaseline = 'top';
      ctx.fillText(`${(given && given.label) || 'Radar'}${radarAt ? ' · ' + clock(radarAt) : ''}`, lx, ly - 4);
      ctx.fillText(vel ? 'toward → away' : 'light → heavy', lx + (vel ? 192 : 228), ly + 18);
    }
    drawLabels(ctx, view, map, taken);

    await drawFrame(ctx, spec, color, spec.credit || (spec.radar === false ? 'Alert: National Weather Service · Map: OC Scanner' : 'Radar: NOAA/NWS via Iowa Environmental Mesonet · Map: OC Scanner'));
    return { blob: await toBlob(canvas), radarOk: !radar || radar.ok === radar.total };
  }
  const toBlob = (canvas) => new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('the browser couldn\'t save the picture'))), 'image/png'));

  // Header and footer, the same on every image.
  async function drawFrame(ctx, spec, color, credit) {
    // Header band
    const g = ctx.createLinearGradient(0, 0, W, 0); g.addColorStop(0, BRAND.navy2); g.addColorStop(1, BRAND.navy);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, HEAD);
    ctx.fillStyle = color; ctx.fillRect(0, HEAD - 12, W, 12);
    const lg = await logo();
    ctx.fillStyle = BRAND.cream; roundRect(ctx, 24, 18, 108, 108, 16); ctx.fill();
    if (lg) ctx.drawImage(lg, 235, 90, 555, 580, 34, 22, 88, 92);           // the shield from the logo
    ctx.textBaseline = 'alphabetic';
    ctx.font = `700 24px ${F.mono}`; ctx.fillStyle = BRAND.red;
    ctx.fillText('OC_SCANNER', 156, 50);
    ctx.fillStyle = '#9fb7c8'; ctx.font = `600 24px ${F.body}`;
    ctx.fillText(spec.kicker ? '  ·  ' + spec.kicker.toUpperCase() : '', 156 + ctx.measureText('OC_SCANNER').width + 20, 50);
    ctx.font = fitText(ctx, spec.title, W - 200, 66, 700, F.head);
    ctx.fillStyle = '#ffffff'; ctx.fillText(spec.title, 154, 112);
    // Colour tag with the warning name, top right
    if (spec.tag) {
      ctx.font = `700 26px ${F.body}`;
      const tw = ctx.measureText(spec.tag).width + 36;
      ctx.fillStyle = color; roundRect(ctx, W - tw - 28, 26, tw, 44, 8); ctx.fill();
      ctx.fillStyle = textOn(color); ctx.textBaseline = 'middle'; ctx.fillText(spec.tag, W - tw - 10, 49);
      ctx.textBaseline = 'alphabetic';
    }
    if (spec.subtitle) {
      ctx.font = fitText(ctx, spec.subtitle, 640, 26, 600, F.body);
      ctx.fillStyle = '#cfe0ea'; ctx.textAlign = 'right'; ctx.fillText(spec.subtitle, W - 28, 112); ctx.textAlign = 'left';
    }

    // Footer band
    ctx.fillStyle = BRAND.cream; ctx.fillRect(0, H - FOOT, W, FOOT);
    ctx.fillStyle = BRAND.red; ctx.fillRect(0, H - FOOT, W, 4);
    ctx.textBaseline = 'middle';
    ctx.font = `700 28px ${F.head}`; ctx.fillStyle = BRAND.navy; ctx.fillText('ocscanner.media', 28, H - FOOT / 2 + 2);
    ctx.font = `600 21px ${F.body}`; ctx.fillStyle = '#3c4d5e';
    ctx.textAlign = 'right';
    ctx.fillText(`${credit} · Made ${dayClock(Date.now())} PT`, W - 28, H - FOOT / 2 + 2);
    ctx.textAlign = 'left';
  }

  // NWS alert geometry: the polygon when there is one, otherwise its forecast/fire zones.
  async function alertShapes(feature) {
    if (feature.geometry) return [feature.geometry];
    const zones = ((feature.properties && feature.properties.affectedZones) || []).slice(0, 14);
    const out = await Promise.all(zones.map((u) => getJSON(u, 9000).then((z) => z.geometry).catch(() => null)));
    return out.filter(Boolean);
  }

  function slug(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40); }
  function stamp() {
    const d = new Date(); const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
  }

  // ── Card kinds ───────────────────────────────────────────────────────────
  async function alertCard(feature, ctx) {
    const p = feature.properties || {};
    const type = warningType(p.event);
    const color = hazardColor(p.event);
    const shapes = await alertShapes(feature);
    const bbox = bboxOf(shapes) || OC_BBOX;
    const st = (ctx && ctx.stations || []).filter((s) => s.ok && s.status !== 'off');
    let chips = [];
    if (type === 'fire') chips = st.slice().sort((a, b) => (b.gust || 0) - (a.gust || 0)).slice(0, 4).map((s) => ({ label: s.name, value: `${s.gust ? 'Gust ' + Math.round(s.gust) : 'Wind ' + Math.round(s.wind || 0)} mph · ${s.rh !== null && s.rh !== undefined ? Math.round(s.rh) + '% RH' : 'RH —'}` }));
    else if (type === 'wind') chips = st.slice().sort((a, b) => (b.gust || 0) - (a.gust || 0)).slice(0, 4).map((s) => ({ label: s.name, value: s.gust ? `Gusts ${Math.round(s.gust)} mph` : `Wind ${Math.round(s.wind || 0)} mph` }));
    else if (type === 'heat') chips = st.slice().sort((a, b) => (b.temp || 0) - (a.temp || 0)).slice(0, 4).map((s) => ({ label: s.name, value: s.temp !== null && s.temp !== undefined ? `${Math.round(s.temp)}°F now` : '—' }));
    const { start, end } = alertTiming(p);
    const res = await render({
      color, tag: p.event, kicker: 'Weather alert', title: p.event,
      subtitle: start ? 'Starts ' + dateClock(start) : end ? 'Until ' + dateClock(end) : (p.severity || ''),
      bbox, shapes, radar: type === 'rain' || type === 'other' || type === 'wind' || type === 'fire',
      facts: [['Areas', shortAreas(p.areaDesc, 4)], ['Starts', start ? dateClock(start) : ''], ['Until', end ? dateClock(end) : ''], ['Issued by', office(p.senderName)]],
      chips: chips.map((c) => Object.assign({ color }, c)),
    });
    return Object.assign(res, { caption: alertCaption(p), filename: `ocscanner-${slug(p.event)}-${stamp()}.png`, alt: `${p.event} for ${shortAreas(p.areaDesc, 6)} ${timingText(p)}. Map of the warning area.` });
  }

  async function fireCard(f) {
    const color = '#ff5a1f';
    const has = f.lon !== undefined && f.lat !== undefined && f.lon !== null;
    const bbox = has ? [f.lon - 0.35, f.lat - 0.25, f.lon + 0.35, f.lat + 0.25] : OC_BBOX;
    const res = await render({
      color, tag: 'Wildfire', kicker: 'Fire', title: `${f.name} Fire`,
      subtitle: f.county ? f.county + ' County' : '', bbox, radar: false, maxZ: 11,
      points: has ? [{ lon: f.lon, lat: f.lat, label: f.name, color, big: true }] : [],
      facts: [['Size', f.acres ? Math.round(f.acres).toLocaleString('en-US') + ' acres' : 'Not yet reported'],
        ['Contained', f.pct !== null && f.pct !== undefined ? Math.round(f.pct) + '%' : 'Not yet reported'],
        ['Reported', f.found ? dayClock(f.found) : '']],
      credit: 'Fire data: NIFC · Map: OC Scanner',
    });
    return Object.assign(res, { caption: fireCaption(f), filename: `ocscanner-fire-${slug(f.name)}-${stamp()}.png`, alt: `Map of the ${f.name} fire${f.county ? ' in ' + f.county + ' County' : ''}.` });
  }

  // extra (from the Storm Index page): { alerts: see groupAlerts, fires: [{name, lon, lat, acres, county}] }
  async function stormCard(s, stations, extra) {
    const x2 = Object.assign({ alerts: [], fires: [] }, extra);
    const kinds = groupAlerts(x2.alerts).slice(0, 6);
    s = Object.assign({ total: (stations || []).length, alerts: x2.alerts.map((a) => a.event) }, s);
    const label = s.status === 'crit' ? 'Critical' : s.status === 'warn' ? 'Elevated' : 'Normal';
    const color = s.status === 'crit' ? '#ff3b30' : s.status === 'warn' ? '#ffb700' : '#00c46a';
    const STC = { crit: '#ff3b30', warn: '#ffb700', ok: '#00c46a', off: '#6b7b88' };
    const off = (stations || []).filter((x) => x.status === 'off').length;
    const pts = (stations || []).filter((x) => x.lon !== undefined && x.lat !== undefined && x.lon !== null).map((x) => ({
      lon: x.lon, lat: x.lat, color: STC[x.status] || STC.off,
      label: x.status === 'crit' || x.status === 'warn' ? `${x.gust ? 'gust ' + Math.round(x.gust) : 'wind ' + Math.round(x.wind || 0)} mph${x.rh !== null && x.rh !== undefined ? ' · ' + Math.round(x.rh) + '% RH' : ''}` : '',
    })).concat(mapFires(x2.fires).map((f) => ({ lon: f.lon, lat: f.lat, color: '#ff7a2f', label: /fire$/i.test(f.name) ? f.name : f.name + ' Fire' })));
    const res = await render({
      color, tag: label, kicker: 'Storm Index', title: `Orange County conditions: ${label}`,
      subtitle: !s.crit && !s.warn && x2.alerts.length ? `${x2.alerts.length} NWS alert${x2.alerts.length > 1 ? 's' : ''} for Orange County` : `${s.crit} critical · ${s.warn} elevated of ${s.total} stations`,
      bbox: [-118.3, 33.15, -116.95, 34.12], points: pts,
      areas: alertAreas(kinds), chips: alertChips(kinds),
      facts: [['Peak gust', s.peak && s.peak.gust ? `${Math.round(s.peak.gust)} mph at ${s.peak.name}` : ''], ['Stations', [[s.crit, 'critical'], [s.warn, 'elevated'], [s.total - s.crit - s.warn - off, 'normal'], [off, 'no report']].filter((x) => x[0] > 0).map((x) => x.join(' ')).join(' · ')]],
      credit: 'Stations & radar: NOAA/NWS/FAA via Iowa Environmental Mesonet · Map: OC Scanner',
    });
    return Object.assign(res, { caption: stormCaption(s), filename: `ocscanner-storm-index-${stamp()}.png`, alt: `Orange County Storm Index map: ${label}.` });
  }

  /* The weather radar page. r: { bbox, tiles, time, velocity, source ('KSOX' or ''), alerts: see groupAlerts } */
  async function radarCard(r) {
    const mid = [(r.bbox[0] + r.bbox[2]) / 2, (r.bbox[1] + r.bbox[3]) / 2];
    if (mid[0] < MAP_AREA[0] || mid[0] > MAP_AREA[2] || mid[1] < MAP_AREA[1] || mid[1] > MAP_AREA[3]) throw new Error('images cover California, southern Nevada and western Arizona; move the map back there');
    const bbox = clampBbox(r.bbox, MAP_AREA);
    const place = placeName(bbox);
    const all = groupAlerts((r.alerts || []).filter((a) => {
      const b = bboxOf(a.geoms);
      return b && b[0] < bbox[2] && b[2] > bbox[0] && b[1] < bbox[3] && b[3] > bbox[1];
    })), shown = all.slice(0, 6);
    const name = r.velocity ? 'Storm-relative velocity' : r.source ? 'Radar' : 'Radar mosaic';
    const res = await render({
      color: FALLBACK_COLOR, tag: r.source ? `${r.source} radar` : 'All radars', kicker: 'Weather radar',
      title: place === 'Regional' ? (r.velocity ? 'Radar velocity' : 'Weather radar') : `${place} ${r.velocity ? 'radar velocity' : 'radar'}`,
      subtitle: r.time ? dateClock(r.time) + ' PT' : 'Latest scan',
      bbox, limit: MAP_AREA, pad: 0, maxZ: 11,
      radar: { tiles: r.tiles, time: r.time, velocity: r.velocity, label: name },
      areas: alertAreas(shown),
      facts: all.length > shown.length ? [['Alerts', `${all.length} kinds in this area; ${shown.length} shown`]] : [],
      chips: alertChips(shown),
    });
    const old = r.time && Date.now() - new Date(r.time) > 20 * 60e3;
    return Object.assign(res, { caption: radarCaption({ place, time: r.time, velocity: r.velocity, alerts: shown.map((k) => k.event) }),
      warn: old ? 'This radar picture is more than 20 minutes old. Check the time before posting.' : '',
      filename: `ocscanner-radar-${stamp()}.png`, alt: `${place} weather radar map${r.time ? ', ' + dateClock(r.time) : ''}.` });
  }

  // Simple drawn sky icons, so they look the same on every device.
  function drawSky(ctx, kind, x, y) {
    const sun = (cx, cy, r) => { ctx.fillStyle = '#ffc93c'; ctx.beginPath(); ctx.arc(cx, cy, r, 0, 7); ctx.fill(); ctx.strokeStyle = '#ffc93c'; ctx.lineWidth = 5; ctx.lineCap = 'round';
      for (let i = 0; i < 8; i++) { const a = (i * Math.PI) / 4; ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * (r + 9), cy + Math.sin(a) * (r + 9)); ctx.lineTo(cx + Math.cos(a) * (r + 19), cy + Math.sin(a) * (r + 19)); ctx.stroke(); } };
    const moon = (cx, cy, r) => { ctx.fillStyle = '#dfe8f5'; ctx.beginPath(); ctx.arc(cx, cy, r, 0.25 * Math.PI, 1.55 * Math.PI); ctx.arc(cx + r * 0.55, cy - r * 0.35, r * 0.8, 1.35 * Math.PI, 0.42 * Math.PI, true); ctx.closePath(); ctx.fill(); };
    const cloud = (cx, cy, c) => { ctx.fillStyle = c; ctx.beginPath(); ctx.arc(cx - 26, cy + 8, 20, 0, 7); ctx.arc(cx, cy - 8, 28, 0, 7); ctx.arc(cx + 28, cy + 6, 22, 0, 7); ctx.fill(); roundRect(ctx, cx - 44, cy + 4, 92, 24, 12); ctx.fill(); };
    ctx.save();
    if (kind === 'sun') sun(x, y, 28);
    else if (kind === 'moon') moon(x, y, 32);
    else if (kind === 'part' || kind === 'partnight') { if (kind === 'part') sun(x + 20, y - 16, 20); else moon(x + 24, y - 18, 22); cloud(x - 6, y + 10, '#cfdbe6'); }
    else if (kind === 'fog') { ctx.strokeStyle = '#b9c7d3'; ctx.lineWidth = 8; ctx.lineCap = 'round'; [-24, -4, 16, 36].forEach((d, i) => { ctx.beginPath(); ctx.moveTo(x - 40 + (i % 2) * 12, y + d - 4); ctx.lineTo(x + 32 + (i % 2) * 12, y + d - 4); ctx.stroke(); }); }
    else {
      cloud(x, y - 6, kind === 'cloud' ? '#b9c7d3' : '#9fb2c2');
      if (kind === 'rain') { ctx.strokeStyle = '#4db8ff'; ctx.lineWidth = 6; ctx.lineCap = 'round'; [-24, 0, 24].forEach((d) => { ctx.beginPath(); ctx.moveTo(x + d + 4, y + 32); ctx.lineTo(x + d - 4, y + 48); ctx.stroke(); }); }
      if (kind === 'snow') { ctx.fillStyle = '#fff'; [-24, 0, 24].forEach((d) => { ctx.beginPath(); ctx.arc(x + d, y + 40, 6, 0, 7); ctx.fill(); }); }
      if (kind === 'storm') { ctx.fillStyle = '#ffc93c'; ctx.beginPath(); ctx.moveTo(x + 6, y + 20); ctx.lineTo(x - 14, y + 42); ctx.lineTo(x - 1, y + 42); ctx.lineTo(x - 8, y + 60); ctx.lineTo(x + 16, y + 34); ctx.lineTo(x + 3, y + 34); ctx.closePath(); ctx.fill(); }
    }
    ctx.restore();
  }

  /* The Weather tab's 7-day forecast. Always NWS (public domain), even when the page itself is showing
     Open-Meteo: Open-Meteo's free service is for non-commercial use, so it isn't put on published images. */
  async function forecastCard({ lat, lon, name }) {
    const pt = (await getJSON(`https://api.weather.gov/points/${(+lat).toFixed(4)},${(+lon).toFixed(4)}`, 12000).catch(() => { throw new Error('the NWS has no forecast for this place, or didn\'t answer'); })).properties || {};
    if (!pt.forecast) throw new Error('the NWS has no forecast for this place');
    const fc = (await getJSON(pt.forecast, 12000).catch(() => { throw new Error('the NWS forecast didn\'t load'); })).properties || {};
    const days = forecastDays((fc.periods || []).filter((p) => new Date(p.endTime) > Date.now()));
    if (!days.length) throw new Error('the NWS forecast was empty');
    const near = pt.relativeLocation && pt.relativeLocation.properties;
    const city = near ? `${near.city}, ${near.state}` : '';
    // "Current Location" is the phone's own position: name the county on the image, not the spot.
    const here = /^current location$/i.test(name || '');
    const inOC = lon > OC_BBOX[0] && lon < OC_BBOX[2] && lat > OC_BBOX[1] && lat < OC_BBOX[3];
    const place = here ? (inOC ? 'Orange County' : near ? near.state : 'Local') : String(name || city).replace(/, (CA|California|US)\b/g, '');
    await fontsReady();
    const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#101f2e'; ctx.fillRect(0, MAP_Y, W, MAP_H);
    const n = days.length, gap = 14, cw = (W - 56 - gap * (n - 1)) / n, top = MAP_Y + 28, ch = MAP_H - 56;
    days.forEach((d, i) => {
      const x = 28 + i * (cw + gap), cx = x + cw / 2;
      const put = (t, y, size, weight, col, fam) => { ctx.font = fitText(ctx, t, cw - 20, size, weight, fam || F.body); ctx.fillStyle = col; ctx.fillText(t, cx, y); };
      ctx.fillStyle = i ? '#1a2d3f' : '#20415c'; roundRect(ctx, x, top, cw, ch, 14); ctx.fill();
      ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
      put(d.label, top + 52, 42, 700, '#fff', F.head);
      put(d.date, top + 84, 25, 600, '#9fb7c8');
      drawSky(ctx, d.icon, cx, top + 150);
      ctx.font = `600 25px ${F.body}`;
      wrap(ctx, d.sky, cw - 22).slice(0, 4).forEach((l, k) => { ctx.fillStyle = '#e3edf4'; ctx.fillText(l, cx, top + 240 + k * 27); });
      if (d.hi !== null) { put(`${d.hi}°`, top + 400, 82, 700, '#fff', F.head); put('HIGH', top + 428, 19, 600, '#9fb7c8'); }
      if (d.lo !== null) { put(`${d.lo}°`, top + 482, 50, 700, '#8fc7ee', F.head); put('LOW', top + 508, 19, 600, '#9fb7c8'); }
      if (d.rain !== null || d.rainNight !== null) put(d.rainNight === null ? `Rain ${d.rain}%` : `Rain ${d.rain || 0}%, night ${d.rainNight}%`, top + 558, 27, 600, d.rain >= 15 || d.rainNight !== null ? '#4db8ff' : '#b8cddb');
      if (d.wind !== null) put(`Wind to ${d.wind} mph`, top + 592, 25, 600, '#b8cddb');
    });
    ctx.textAlign = 'left';
    const made = fc.updateTime || fc.generatedAt;
    const spec = { kicker: 'Forecast', title: `${place} 7-day forecast`, tag: 'NWS forecast',
      subtitle: [here || !city || city.startsWith(place + ',') ? '' : `For ${city}`, made ? 'Updated ' + dayClock(made) : ''].filter(Boolean).join(' · ') };
    await drawFrame(ctx, spec, FALLBACK_COLOR, 'Forecast: National Weather Service');
    return { blob: await toBlob(canvas), radarOk: true, caption: forecastCaption(place, days), filename: `ocscanner-forecast-${stamp()}.png`,
      alt: `${place} 7-day forecast: ` + days.map((d) => `${d.label} ${d.sky}${d.hi !== null ? ', high ' + d.hi : ''}${d.lo !== null ? ', low ' + d.lo : ''}`).join('; ') + '.' };
  }

  root.WxCard = Object.assign({ render, alertCard, fireCard, stormCard, radarCard, forecastCard }, pure);
})(typeof window !== 'undefined' ? window : globalThis);
