/* P0-001a: metadata only; no agent transport or model calls. */
(function (root) {
  'use strict';
  const excluded = ['held', 'income', 'credentials', 'newsroom-local'];
  const iso = value => {
    if (value === null || value === undefined || value === '') return null;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  };
  const digestMeta = record => ({ generatedAt: iso(record?.generatedAt), checkedAt: iso(record?.checkedAt), readStatus: record?.checkOk === true ? 'ok' : record?.checkOk === false ? 'failed' : 'not-checked' });
  const digestLabel = record => {
    const d = digestMeta(record);
    return (d.generatedAt ? 'Generated ' + new Date(d.generatedAt).toLocaleString() : 'Generation time unknown') +
      ' · Last checked ' + (d.checkedAt ? new Date(d.checkedAt).toLocaleString() : 'unknown') + ' · Read status ' + d.readStatus;
  };
  const feedState = f => f.off ? 'off' : f.limited ? 'limited' : f.stale ? 'stale' : f.ok ? 'ok' : 'failing';
  const cleanHealth = data => {
    if (!data || !Array.isArray(data.feeds)) throw new Error('Invalid GI health response');
    return { snapshotBuiltAt: iso(data.snapshotBuiltAt), feeds: data.feeds.map(f => ({
      id: String(f.id || '').slice(0,80), label: String(f.label || f.id || '').slice(0,160), state: feedState(f),
      lastSuccess: iso(f.lastSuccess), lastAttempt: iso(f.lastAttempt)
    })) };
  };
  let digest = {}, health = null, checkedAt = null, pending = null, error = null;
  function context() {
    return { schemaVersion: 'p0-context-1', builtAt: new Date().toISOString(), excluded: [...excluded],
      digest: digestMeta(digest), gi: { snapshotRef: health?.snapshotBuiltAt ? { id: 'socal', builtAt: health.snapshotBuiltAt } : null,
        checkedAt, readStatus: error ? 'failed' : health ? 'ok' : 'not-checked', feeds: (health?.feeds || []).map(({id, state, lastSuccess, lastAttempt}) => ({id, state, lastSuccess, lastAttempt})) },
      agents: { claude: 'not-connected', codex: 'not-connected' } };
  }
  const localTime = value => value ? new Date(value).toLocaleString() : 'unknown';
  function render() {
    document.getElementById('aiops-digest').textContent = digestLabel(digest);
    document.getElementById('aiops-gi-time').textContent =
      'Snapshot ' + localTime(health?.snapshotBuiltAt) + ' · Last checked ' + localTime(checkedAt) +
      (error ? ' · Health check failed; retained data may be stale' : '');
    const list = document.getElementById('aiops-feeds'); list.replaceChildren();
    for (const f of health?.feeds || []) {
      const row = document.createElement('p');
      row.textContent = f.label + ' — ' + f.state + ' · Last success ' + (f.lastSuccess ? localTime(f.lastSuccess) : 'never');
      list.appendChild(row);
    }
    // Invalidate a previously built preview when underlying metadata changes.
    document.getElementById('aiops-context').textContent = '';
  }
  function open() {
    try { digest = JSON.parse(localStorage.getItem('hq-ai-digest') || '{}') || {}; } catch (_) {}
    render();
    if (pending) return pending;
    pending = (async () => {
      checkedAt = new Date().toISOString();
      try {
        const response = await fetch('/gi/v1/health', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(15000) });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        health = cleanHealth(await response.json()); error = null;
        markHealth('AI Ops GI health', true);
      } catch (e) { error = e.message; markHealth('AI Ops GI health', false, e.message); }
      render();
    })().finally(() => { pending = null; });
    return pending;
  }
  root.AIOps = { iso, digestMeta, digestLabel, feedState, cleanHealth, context, open,
    setDigest(value) { digest = value; render(); },
    preview() { document.getElementById('aiops-context').textContent = JSON.stringify(context(), null, 2); }
  };
})(typeof window === 'undefined' ? globalThis : window);
