// Builds assets/share-map.json, the map drawn under OC Scanner's share images (wxcard.js).
//
// Every source is public domain, so the finished images can be published anywhere:
//   • counties and states: US Census Bureau cartographic boundaries, packaged as npm us-atlas@3 (counties-10m.json)
//   • Mexico and highways: Natural Earth 10m (ne_10m_admin_0_countries.geojson, ne_10m_roads.geojson)
//
// Run: node tools/build-share-map.mjs <counties-10m.json> <ne countries.geojson> <ne roads.geojson>
// Only needed again if the map should cover a different area.
import fs from 'node:fs';

const [countiesFile, countriesFile, roadsFile] = process.argv.slice(2);
if (!roadsFile) { console.error('usage: build-share-map.mjs counties-10m.json ne_10m_admin_0_countries.geojson ne_10m_roads.geojson'); process.exit(1); }
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const AREA = [-128, 30, -106, 40];               // everything an image can show
const COUNTY_STATES = { '06': 1, '32': 1, '04': 1 };   // CA, NV, AZ get county lines; other states an outline
const r4 = (n) => Math.round(n * 1e4) / 1e4;
const r3 = (n) => Math.round(n * 1e3) / 1e3;
const inArea = ([x, y]) => x >= AREA[0] && x <= AREA[2] && y >= AREA[1] && y <= AREA[3];
const polysOf = (g) => (!g ? [] : g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []);

// ── TopoJSON → coordinates (only what this file needs) ──
const topo = read(countiesFile);
const { scale: [sx, sy], translate: [tx, ty] } = topo.transform;
const arcs = topo.arcs.map((a) => { let x = 0, y = 0; return a.map(([dx, dy]) => { x += dx; y += dy; return [x * sx + tx, y * sy + ty]; }); });
const ringOf = (ids) => ids.reduce((out, i) => out.concat((i < 0 ? arcs[~i].slice().reverse() : arcs[i]).slice(out.length ? 1 : 0)), []);
const topoPolys = (g) => (g.type === 'Polygon' ? [g.arcs] : g.type === 'MultiPolygon' ? g.arcs : []).map((p) => p.map(ringOf));

// Clip a ring to AREA (Sutherland–Hodgman) so far-away outlines don't bloat the file.
function clipRing(ring) {
  const edges = [[0, AREA[0], 1], [0, AREA[2], -1], [1, AREA[1], 1], [1, AREA[3], -1]];
  let pts = ring;
  for (const [axis, lim, sign] of edges) {
    const inside = (p) => (p[axis] - lim) * sign >= 0;
    const out = [];
    pts.forEach((p, i) => {
      const q = pts[(i + pts.length - 1) % pts.length];
      if (inside(p) !== inside(q)) { const t = (lim - q[axis]) / (p[axis] - q[axis]); out.push([q[0] + t * (p[0] - q[0]), q[1] + t * (p[1] - q[1])]); }
      if (inside(p)) out.push(p);
    });
    pts = out;
    if (!pts.length) break;
  }
  return pts;
}
const tidy = (poly, r) => poly.map((ring) => clipRing(ring).map(([x, y]) => [r(x), r(y)])
  .filter((p, i, a) => !i || p[0] !== a[i - 1][0] || p[1] !== a[i - 1][1])).filter((ring) => ring.length > 3);

const states = [], counties = [];
for (const g of topo.objects.states.geometries) {
  const c = topoPolys(g).map((p) => tidy(p, COUNTY_STATES[g.id] ? r4 : r3)).filter((p) => p.length);
  if (c.length) states.push({ n: g.properties.name, c });
}
for (const g of topo.objects.counties.geometries) {
  if (!COUNTY_STATES[String(g.id).slice(0, 2)]) continue;
  const c = topoPolys(g).map((p) => tidy(p, r4)).filter((p) => p.length);
  if (c.length) counties.push({ id: g.id, n: g.properties.name, c });
}
const mexico = read(countriesFile).features.find((f) => f.properties.ADM0_A3 === 'MEX');
states.push({ n: 'Mexico', c: polysOf(mexico.geometry).map((p) => tidy(p, r3)).filter((p) => p.length) });

const roads = [];
for (const f of read(roadsFile).features) {
  if (!f.geometry || !/Highway/.test(f.properties.type)) continue;
  const lines = f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.coordinates;
  for (const l of lines) {
    let run = [];
    const flush = () => { if (run.length > 1) roads.push({ n: f.properties.name || '', m: /Major/.test(f.properties.type) ? 1 : 0, k: f.properties.scalerank, c: run }); run = []; };
    for (const p of l) { if (inArea(p)) run.push([r4(p[0]), r4(p[1])]); else flush(); }
    flush();
  }
}
const out = new URL('../assets/share-map.json', import.meta.url);
fs.writeFileSync(out, JSON.stringify({ about: 'Public domain: US Census Bureau boundaries, Natural Earth highways. Built by tools/build-share-map.mjs.', area: AREA, states, counties, roads }));
console.log(`${states.length} states, ${counties.length} counties, ${roads.length} roads, ${Math.round(fs.statSync(out).size / 1024)} KB`);
