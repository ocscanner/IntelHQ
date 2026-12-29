/* Site health: the Status page's view of the checks the HQ Worker runs every 5 minutes (hq-ops/). Read only. */
(function (root) {
  'use strict';
  const LOOK = { ok: ['OK', 'var(--accent3)'], warn: ['CHECK', 'var(--warn)'], down: ['DOWN', 'var(--danger)'], off: ['NOT SET UP', 'var(--muted)'] };
  const GROUPS = ['Sites', 'Services', 'Backups', 'Restore drills'];
  const STOPPED_AFTER = 20 * 60000; // four missed checks
  const when = (iso) => (iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'never');

  /** One line for the top of the panel: { state, text }. */
  function summary(data, now = Date.now()) {
    if (!data || !data.at) return { state: 'off', text: 'The first check runs within 5 minutes of publishing.' };
    if (now - Date.parse(data.at) > STOPPED_AFTER) return { state: 'down', text: `The checks have stopped. Last run ${when(data.at)}, so everything below may be out of date.` };
    const bad = Object.values(data.checks).filter((c) => c.state === 'down' || c.state === 'warn');
    if (!bad.length) return { state: 'ok', text: 'Everything is working.' };
    return { state: bad.some((c) => c.state === 'down') ? 'down' : 'warn', text: `${bad.length === 1 ? 'One thing needs' : bad.length + ' things need'} a look: ${bad.map((c) => (c.group === 'Sites' || c.group === 'Services' ? c.label : `${c.label} (${c.group === 'Backups' ? 'backup' : 'restore drill'})`)).join(', ')}.` };
  }

  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  function row(c) {
    const [name, color] = LOOK[c.state] || LOOK.off, r = el('div', 'sh-row');
    r.style.setProperty('--sh', color);
    const mid = el('div', 'sh-mid'); mid.append(el('div', 'sh-name', c.label), el('div', 'sh-detail', c.detail + (c.pending ? ' · rechecking' : '') + (c.state === 'down' || c.state === 'warn' ? ` · since ${when(c.since)}` : '')));
    r.append(el('span', 'sh-dot'), mid, el('span', 'sh-tag', name));
    return r;
  }

  function render(data, error) {
    const top = document.getElementById('sh-summary'), grid = document.getElementById('sh-groups'), log = document.getElementById('sh-events');
    if (!top) return;
    const s = error ? { state: 'warn', text: error } : summary(data);
    top.style.setProperty('--sh', LOOK[s.state][1]);
    top.replaceChildren(el('span', 'sh-dot'), el('strong', '', s.text), el('span', 'sh-detail', data && data.at ? `Checked ${when(data.at)}` : ''));
    if (!data) return; // keep what is already on screen
    const checks = Object.values(data.checks);
    grid.replaceChildren(...GROUPS.filter((g) => checks.some((c) => c.group === g)).map((g) => {
      const box = el('div', 'sh-box'); box.append(el('h3', '', g), ...checks.filter((c) => c.group === g).map(row)); return box;
    }));
    const events = data.events.slice(0, 10);
    log.replaceChildren(...(events.length ? events.map((e) => {
      const kind = e.group === 'Backups' ? ' backup' : e.group === 'Restore drills' ? ' restore drill' : '';
      return el('div', 'sh-detail', `${when(e.at)} · ${e.label}${kind}: ${LOOK[e.to][0]} (was ${LOOK[e.from][0]}) · ${e.detail}`);
    }) : [el('div', 'sh-detail', 'No changes recorded yet.')]));
  }

  let pending = null;
  function open() {
    return (pending ||= (async () => {
      try {
        const r = await fetch('/ops/health', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(15000) });
        if (!r.ok || !(r.headers.get('Content-Type') || '').includes('json')) throw new Error(r.status === 403 ? 'Sign in to HQ again to see site health.' : 'Site health could not be loaded.');
        render(await r.json());
      } catch (e) { render(null, /^S/.test(e.message) ? e.message : 'Site health could not be loaded.'); }
    })().finally(() => { pending = null; }));
  }
  root.SiteHealth = { summary, render, open };
})(typeof window === 'undefined' ? globalThis : window);
