// The five monitoring presets. One definition, used by the Worker (tagging and filtering)
// and returned to hq by /v1/presets so the page and any later map explorer agree.
// Boxes are [west, south, east, north] in degrees.

import { inBox } from './util.js';

export const PRESETS = [
  {
    id: 'socal',
    label: 'Southern California',
    short: 'SoCal',
    center: [33.9, -117.6], zoom: 7,
    boxes: [[-121.4, 32.45, -114.1, 35.85]],      // San Luis Obispo to the border, inland to the Colorado River
    sameCodes: ['006059', '006037', '006065', '006071', '006073', '006111', '006083', '006079', '006025'],
    minMag: 2.0,
    cameras: true,
  },
  {
    id: 'us',
    label: 'United States',
    short: 'US',
    center: [39.5, -98.5], zoom: 4,
    boxes: [[-125.0, 24.3, -66.9, 49.5], [-170.0, 51.0, -129.0, 71.5], [-160.6, 18.8, -154.7, 22.3]],
    minMag: 4.0,
    cameras: true,                                  // Caltrans: California only
  },
  {
    id: 'mideast',
    label: 'Middle East',
    short: 'Middle East',
    center: [29.5, 44.0], zoom: 4,
    boxes: [[24.5, 12.0, 63.5, 42.2]],              // Egypt to Iran, Yemen to Türkiye
    minMag: 4.5,
  },
  {
    id: 'indopac',
    label: 'Indo-Pacific',
    short: 'Indo-Pacific',
    center: [15.0, 125.0], zoom: 3,
    boxes: [[68.0, -47.0, 180.0, 50.0], [-180.0, -47.0, -150.0, 50.0]],   // India to Hawaii, Japan to Australia
    minMag: 5.0,
  },
  {
    id: 'space',
    label: 'Space & Aerospace',
    short: 'Space',
    center: [20, 0], zoom: 2,
    boxes: [],                                       // global; chosen by kind, not place
    kinds: ['space'],
    minMag: null,
  },
];

export const PRESET_IDS = PRESETS.map((p) => p.id);
export const presetById = (id) => PRESETS.find((p) => p.id === id) || null;

// Text cues for items with no coordinates (news headlines). Kept short on purpose:
// a wrong tag only puts a headline in one more list, it never publishes anything.
const TEXT_CUES = {
  socal: /\b(orange county|los angeles|l\.a\.|san diego|riverside|san bernardino|ventura|santa barbara|anaheim|irvine|santa ana|long beach|inland empire|socal|southern california)\b/i,
  us: /\b(u\.s\.|united states|american|washington|pentagon|white house|congress|fbi|fema|nws|national guard|texas|florida|california|new york|chicago)\b/i,
  mideast: /\b(israel\w*|gaza|west bank|hamas|hezbollah|iran\w*|iraq\w*|syria\w*|lebanon|lebanese|yemen\w*|houthi\w*|red sea|saudi\w*|jordan\w*|egypt\w*|qatar\w*|uae|emirat\w*|kuwait\w*|bahrain\w*|oman\w*|turkey|t[uü]rkiye|turkish|strait of hormuz|tehran|jerusalem|beirut|damascus|baghdad|sanaa)\b/i,
  indopac: /\b(taiwan\w*|china|chinese|beijing|south china sea|east china sea|philippin\w*|manila|japan\w*|tokyo|okinawa|north korea\w*|pyongyang|south korea\w*|seoul|india\w*|indonesia\w*|vietnam\w*|australia\w*|guam|hawaii|pacific|myanmar|thailand|malaysia|singapore|pla|indo-pacific)\b/i,
  space: /\b(rocket|launch(es|ed)?|spacex|falcon 9|starship|blue origin|ula|vulcan|nasa|space force|satellite|iss|space station|vandenberg|solar (storm|flare)|geomagnetic|aurora|asteroid|orbit\w*|artemis)\b/i,
};

// Which presets an item belongs to.
export function regionsFor(item) {
  const out = new Set(item.regions || []);
  if (item.lat !== null && item.lon !== null && item.lat !== undefined && item.lon !== undefined) {
    for (const p of PRESETS) if (p.boxes.some((b) => inBox(item.lat, item.lon, b))) out.add(p.id);
  }
  if (item.kind === 'space') out.add('space');
  if (item.kind === 'news' || item.kind === 'event') {
    const text = item.title + ' ' + (item.summary || '');
    for (const [id, re] of Object.entries(TEXT_CUES)) if (re.test(text)) out.add(id);
  }
  // A headline with no place cue falls back to its query's hint (GDELT's US query).
  if (!out.size && item.hint) out.add(item.hint);
  // SoCal is inside the US.
  if (out.has('socal')) out.add('us');
  return [...out];
}

// Preset-specific thresholds (an M2 quake matters in SoCal, not in the Indo-Pacific list).
export function passesPreset(item, preset) {
  if (!item.regions || !item.regions.includes(preset.id)) return false;
  if (preset.kinds && !preset.kinds.includes(item.kind) && !(item.kind === 'news' && item.regions.includes('space'))) return false;
  if (item.kind === 'quake' && preset.minMag !== null && (item.magnitude || 0) < preset.minMag) return false;
  if (item.kind === 'alert' && preset.id !== 'socal' && !/warning|emergency/i.test(item.title)) return false;
  return true;
}
