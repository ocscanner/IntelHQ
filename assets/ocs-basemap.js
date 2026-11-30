/*
 * OC Scanner shared basemap — the Dark Matter look OSIRIS uses.
 *
 * OSIRIS draws CARTO's Dark Matter design with MapLibre on vector tiles from its own tile server.
 * CARTO's own tiles now need an API key and a commercial licence past the free tier, so this uses
 * the same Dark Matter design (OpenMapTiles' open-source port) on OpenFreeMap's public vector tiles:
 * free, no key, no request limits. Light theme uses Positron, its light companion.
 *
 * How it works with our Leaflet maps:
 *   • the page adds its usual Esri tiles first, so a map never sits blank;
 *   • this loads MapLibre (vendored here, ~1 MB, cached after the first visit), draws the vector
 *     basemap into Leaflet's tile pane and, once it has drawn, removes the Esri layers it was given;
 *   • with `labelsPane`, place names go in a second layer in that pane, above radar and alerts.
 * If the browser has no WebGL, or OpenFreeMap or MapLibre fails, the Esri layers simply stay.
 *
 *   ocsBasemap(map, { theme: 'dark' | 'light', labelsPane: 'labels', replace: [esriBase, esriLabels] })
 *
 * Licences: MapLibre GL JS (BSD-3-Clause), maplibre-gl-leaflet (ISC), Dark Matter / Positron styles
 * (BSD/CC BY), map data © OpenStreetMap contributors (ODbL), tiles OpenFreeMap / OpenMapTiles.
 */
(function () {
  'use strict';
  const here = (document.currentScript && document.currentScript.src) || location.href;
  const VENDOR = new URL('vendor/maplibre/', here).href;
  const STYLE = { dark: 'https://tiles.openfreemap.org/styles/dark', light: 'https://tiles.openfreemap.org/styles/positron' };
  const ATTR = '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> · ' +
    '<a href="https://openmaptiles.org/" target="_blank" rel="noopener">© OpenMapTiles</a> · ' +
    'Data <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>';

  function addTag(tag, attrs) {
    return new Promise((resolve, reject) => {
      const el = document.createElement(tag);
      Object.assign(el, attrs);
      el.onload = () => resolve();
      el.onerror = () => reject(new Error('could not load ' + (attrs.src || attrs.href)));
      document.head.appendChild(el);
    });
  }
  let libs = null;
  function loadLibs() {
    if (window.maplibregl && window.L && L.maplibreGL) return Promise.resolve();
    if (!libs) {
      libs = Promise.all([
        addTag('link', { rel: 'stylesheet', href: VENDOR + 'maplibre-gl.css?v=5.24.1' }),
        window.maplibregl ? null : addTag('script', { src: VENDOR + 'maplibre-gl.js?v=5.24.1' }),
      ]).then(() => (L.maplibreGL ? null : addTag('script', { src: VENDOR + 'leaflet-maplibre-gl.js?v=0.1.4' })));
      libs.catch(() => { libs = null; });
    }
    return libs;
  }
  const styles = {};
  function loadStyle(theme) {
    if (!styles[theme]) {
      styles[theme] = fetch(STYLE[theme], { credentials: 'omit' }).then((r) => {
        if (!r.ok) throw new Error('OpenFreeMap style HTTP ' + r.status);
        return r.json();
      });
      styles[theme].catch(() => { delete styles[theme]; });
    }
    return styles[theme];
  }
  function hasWebGL() {
    try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch (e) { return false; }
  }
  // Resolve once MapLibre has drawn its first full frame (or give up after `ms`).
  function drawn(layer, ms) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('basemap did not draw in time')), ms);
      const gl = layer.getMaplibreMap && layer.getMaplibreMap();
      if (!gl) { clearTimeout(t); reject(new Error('no map')); return; }
      gl.once('idle', () => { clearTimeout(t); resolve(); });
      gl.once('error', (e) => { if (e && e.error && /style|source/i.test(String(e.error.message))) { clearTimeout(t); reject(e.error); } });
    });
  }

  window.ocsBasemap = async function (map, opts = {}) {
    const theme = opts.theme === 'light' ? 'light' : 'dark';
    const replace = (opts.replace || []).filter(Boolean);
    const added = [];
    try {
      if (!hasWebGL()) throw new Error('no WebGL');
      const [, style] = await Promise.all([loadLibs(), loadStyle(theme)]);
      const common = { interactive: false, fadeDuration: 0, maxTileCacheSize: 256 };
      if (opts.labelsPane) {
        const base = L.maplibreGL({ ...common, style: { ...style, layers: style.layers.filter((l) => l.type !== 'symbol') }, attributionControl: { customAttribution: ATTR } });
        const labels = L.maplibreGL({ ...common, pane: opts.labelsPane, style: { ...style, layers: style.layers.filter((l) => l.type === 'symbol') }, attributionControl: false });
        added.push(base, labels);
      } else {
        added.push(L.maplibreGL({ ...common, style, attributionControl: { customAttribution: ATTR } }));
      }
      added.forEach((l) => l.addTo(map));
      await drawn(added[0], 15000);
      replace.forEach((l) => { try { map.removeLayer(l); } catch (e) { /* already gone */ } });
      return { ok: true, layers: added };
    } catch (e) {
      added.forEach((l) => { try { map.removeLayer(l); } catch (x) { /* gone */ } });
      if (window.console) console.warn('[ocs-basemap] keeping the Esri basemap:', e && e.message);
      return { ok: false, error: e && e.message };
    }
  };
})();
