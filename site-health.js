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
    const checks = Object.values(data.checks).filter((c) => c.id !== 'practice' || c.state !== 'off');
    grid.replaceChildren(...GROUPS.filter((g) => checks.some((c) => c.group === g)).map((g) => {
      const box = el('div', 'sh-box'); box.append(el('h3', '', g), ...checks.filter((c) => c.group === g).map(row)); return box;
    }));
    const events = data.events.slice(0, 10);
    log.replaceChildren(...(events.length ? events.map((e) => {
      const kind = e.group === 'Backups' ? ' backup' : e.group === 'Restore drills' ? ' restore drill' : '';
      return el('div', 'sh-detail', `${when(e.at)} · ${e.label}${kind}: ${LOOK[e.to][0]} (was ${LOOK[e.from][0]}) · ${e.detail}`);
    }) : [el('div', 'sh-detail', 'No changes recorded yet.')]));
  }

  /* ── Phone alerts: this device, a backup email, the morning summary and a practice run. Sent by hq-ops/alerts.js. ── */
  const ON = 'hq_health_alerts_endpoint'; // the address this device last turned on, so a changed one can be replaced
  let alerts = null, note = '', busy = false;
  const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const canPush = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const deviceName = () => { const u = navigator.userAgent; return /iPhone/.test(u) ? 'iPhone' : isIOS() ? 'iPad' : /Android/.test(u) ? 'Android phone' : /Mac/.test(u) ? 'Mac' : /Windows/.test(u) ? 'Windows PC' : 'Device'; };
  const keyBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const sameKey = (sub, key) => { const a = sub.options && sub.options.applicationServerKey; if (!a) return false; const b = keyBytes(key), x = new Uint8Array(a); return x.length === b.length && x.every((v, i) => v === b[i]); };
  const currentSub = async () => (canPush() ? (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription() : null);
  async function api(body) {
    const r = await fetch('/ops/alerts', { method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(30000), ...(body ? { headers: { 'Content-Type': 'application/json', 'X-HQ-Alerts': '1' }, body: JSON.stringify(body) } : {}) });
    const j = (r.headers.get('Content-Type') || '').includes('json') ? await r.json() : {};
    if (!r.ok || !(r.headers.get('Content-Type') || '').includes('json')) throw new Error(j.error || 'Sign in to HQ again');
    return j;
  }
  const save = (sub, replaces) => api({ action: 'subscribe', subscription: sub.toJSON(), label: deviceName(), ...(replaces ? { replaces } : {}) }).then(() => localStorage.setItem(ON, sub.endpoint));
  async function loadAlerts() {
    try {
      let info = await api(), sub = await currentSub();
      const was = localStorage.getItem(ON);
      // The phone (or the Elections desk) can swap this device's address. Alerts were on here, so carry them over.
      if (sub && was && was !== sub.endpoint && sameKey(sub, info.publicKey)) { await save(sub, was); info = await api(); }
      alerts = { ...info, here: sub && info.devices.some((d) => d.endpoint === sub.endpoint) ? sub.endpoint : null };
    } catch (e) { note = e.message; }
    drawAlerts();
  }
  async function act(run, done) {
    if (busy) return; busy = true; note = 'Working…'; drawAlerts();
    try { await run(); note = done; } catch (e) { note = e.message; }
    busy = false; await loadAlerts();
  }
  const turnOn = () => act(async () => {
    if ((await Notification.requestPermission()) !== 'granted') throw new Error("Notifications are blocked for HQ in this device's settings.");
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (sub && !sameKey(sub, alerts.publicKey)) { await sub.unsubscribe(); sub = null; }
    sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(alerts.publicKey) });
    await save(sub, localStorage.getItem(ON));
    await api({ action: 'test', endpoint: sub.endpoint });
  }, 'Alerts are on. A first one is on its way to this device.');
  // The browser's own subscription stays: the Elections desk alerts share it.
  const turnOff = () => act(async () => { await api({ action: 'unsubscribe', endpoint: alerts.here }); localStorage.removeItem(ON); }, 'Alerts are off on this device.');

  /* ── Away Mode: the switch, its dates and the 24-hour override. Kept by hq-ops/mode.js; Command Center follows it. ── */
  const dayName = (day) => new Date(day + 'T12:00:00').toLocaleDateString([], { month: 'short', day: 'numeric' });
  /** The status line for the mode: { name, detail }. */
  function modeText(m) {
    if (m.overrideUntil) return { name: 'Back to normal for now', detail: `Quiet again ${when(m.overrideUntil)}.` };
    if (m.active) return { name: `On${m.until ? ` until ${dayName(m.until)}` : ' until you turn it off'}`, detail: 'Alerts only for outages, failed publishing and weather warnings to approve. Nothing new posts without your approval. Summary on Sundays, or when something is down.' };
    return { name: 'Off', detail: m.startsOn ? `Starts by itself ${dayName(m.startsOn)} and ends after ${dayName(m.to)}.` : 'While you are away: only outages, failed publishing and weather warnings reach you, and automatic posts wait for you.' };
  }
  function drawMode(m, line, btn) {
    const card = el('div', 'sh-box'); card.append(el('h3', '', 'Away Mode'));
    const set = (body, done) => () => act(() => api({ action: 'mode', ...body }), done);
    const { name, detail } = modeText(m), on = m.active || m.overrideUntil;
    card.append(line(name, detail, on ? btn('Turn off', set({ set: 'off' }, 'Away Mode is off.')) : btn('Turn on', set({ set: 'on' }, 'Away Mode is on.'))));
    if (m.overrideUntil) card.append(line('Quiet again now', 'Ends the 24 hours early.', btn('Go quiet', set({ set: 'quiet' }, 'Away Mode is on.'))));
    else if (m.active) card.append(line('Need everything back?', 'Normal alerts for 24 hours, then quiet again.', btn('Normal for 24 hours', set({ set: 'normal' }, 'Back to normal for 24 hours.'))));
    const day = (id, label, value) => { const i = el('input', 'sh-email sh-day'); i.id = id; i.type = 'date'; i.value = value; i.disabled = busy; i.setAttribute('aria-label', label); return i; };
    const from = day('sh-from', 'First day', m.from || ''), to = day('sh-to', 'Last day', m.to || '');
    card.append(line('Dates', m.from ? 'Starts and ends by itself.' : 'Pick a first and last day, and it starts and ends by itself.', from, to, btn('Save dates', saveDates(from, to))));
    function saveDates(a, b) { return () => { const dates = { set: 'dates', from: a.value, to: b.value }; a.blur(); b.blur(); act(() => api({ action: 'mode', ...dates }), dates.from ? 'Dates saved.' : 'Dates cleared.'); }; }
    return card;
  }

  function drawAlerts() {
    const box = document.getElementById('sh-alerts'); if (!box) return;
    const typing = document.getElementById('sh-email'); if (!busy && [typing, ...document.querySelectorAll('.sh-day')].some((i) => i && document.activeElement === i)) return; // don't wipe what is being typed
    const btn = (text, run) => { const b = el('button', 'rbtn', text); b.type = 'button'; b.disabled = busy; b.addEventListener('click', run); return b; };
    const line = (name, detail, ...controls) => { const r = el('div', 'sh-row'), mid = el('div', 'sh-mid'); mid.append(el('div', 'sh-name', name), el('div', 'sh-detail', detail)); r.append(mid, ...controls); return r; };
    const card = el('div', 'sh-box'); card.append(el('h3', '', 'Phone alerts'));
    if (alerts) {
      const others = alerts.devices.filter((d) => d.endpoint !== alerts.here).map((d) => d.label), failed = alerts.devices.filter((d) => d.lastError);
      const where = (others.length ? ` Also on: ${others.join(', ')}.` : '') + (failed.length ? ` Last alert failed on: ${failed.map((d) => d.label).join(', ')}.` : '');
      if (alerts.here) card.append(line('On for this device', 'One alert when something goes down.' + where, btn('Turn off', turnOff)));
      else if (canPush()) card.append(line('Off for this device', 'One alert when something goes down.' + where, btn('Turn on', turnOn)));
      else card.append(line('Not available here', (isIOS() ? 'Open HQ from its Home Screen icon to turn alerts on.' : 'This browser can\'t receive alerts.') + where));

      const email = el('input', 'sh-email'); email.id = 'sh-email'; email.type = 'email'; email.value = alerts.email; email.placeholder = 'you@example.com'; email.setAttribute('aria-label', 'Backup email'); email.disabled = busy;
      const saveEmail = () => { const to = email.value.trim(); email.blur(); act(async () => { await api({ action: 'settings', email: to }); if (to) { try { await api({ action: 'test', to: 'email' }); } catch (e) { throw new Error(`Saved, but the test email failed: ${e.message}`); } } }, to ? 'Saved. A test email is on its way.' : 'Backup email removed.'); };
      card.append(line('Backup email', 'Used if no phone can be reached, and for the morning summary.', email, btn('Save', saveEmail)));
      card.append(line('Morning summary', alerts.summary ? `${alerts.mode && alerts.mode.active ? 'Sundays at 7 AM, and any morning something is down' : 'Every day at 7 AM'}, ${alerts.email ? 'by email' : 'as a phone alert'}. If it stops coming, the checks have stopped.` : 'Off.', btn(alerts.summary ? 'Turn off' : 'Turn on', () => act(() => api({ action: 'settings', summary: !alerts.summary }), alerts.summary ? 'Morning summary is off.' : 'Morning summary is on.'))));
      card.append(alerts.practiceUntil ? line('Practice running', 'One alert should arrive within 10 minutes. Only one.') : line('Practice', 'Pretend something broke, to check that exactly one alert arrives.', btn('Start', () => act(() => api({ action: 'practice' }), 'Practice started.'))));
      const last = alerts.recent[0];
      if (last) card.append(line('Last sent', `${when(last.at)} · ${last.title} · ${last.via ? 'by ' + last.via : 'not delivered: ' + last.error}`));
    }
    if (note) { const n = el('div', 'sh-note', note); n.setAttribute('role', 'status'); card.append(n); }
    box.replaceChildren(card, ...(alerts && alerts.mode ? [drawMode(alerts.mode, line, btn)] : []));
  }

  let pending = null;
  function open() {
    loadAlerts();
    return (pending ||= (async () => {
      try {
        const r = await fetch('/ops/health', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(15000) });
        if (!r.ok || !(r.headers.get('Content-Type') || '').includes('json')) throw new Error(r.status === 403 ? 'Sign in to HQ again to see site health.' : 'Site health could not be loaded.');
        render(await r.json());
      } catch (e) { render(null, /^S/.test(e.message) ? e.message : 'Site health could not be loaded.'); }
    })().finally(() => { pending = null; }));
  }
  root.SiteHealth = { summary, modeText, render, open };
})(typeof window === 'undefined' ? globalThis : window);
