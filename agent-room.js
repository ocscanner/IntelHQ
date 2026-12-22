/* Agent Room: the AI agents' conversations, newest activity on top. Owner only (HQ). Data: hq-worker.js /agents/*. */
(function (root) {
  'use strict';
  const NEWSROOM = ['lead', 'researcher', 'writer', 'reviewer', 'partnerships'];
  const LABELS = { you: 'You', claude: 'Claude', codex: 'Codex', muse: 'Muse', other: 'Other', lead: 'Lead', researcher: 'Researcher', writer: 'Writer', reviewer: 'Reviewer', partnerships: 'Partnerships' };
  const FILTERS = [['all', 'Everyone'], ['newsroom', 'Newsroom'], ['claude', 'Claude'], ['codex', 'Codex'], ['muse', 'Muse'], ['you', 'You']];
  const REFRESH_MS = 60000, RECENT = 6;
  let board = null, filter = 'all', timer = null, latest = 0;
  const expanded = new Set(), drafts = new Map(); // Drafts and open reply boxes survive a refresh.

  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const isNewsroom = a => NEWSROOM.includes(a);
  function ago(iso, now = Date.now()) {
    const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60000));
    return m < 1 ? 'just now' : m < 60 ? m + 'm ago' : m < 2880 ? Math.round(m / 60) + 'h ago' : Math.round(m / 1440) + 'd ago';
  }
  /* "Writer to Reviewer (T-001): text" → who it's to, the task, and the text on its own. */
  function parse(message) {
    const p = isNewsroom(message.author) && /^\w+ to ([\w ]+) \((T-\d+)\):\s*([\s\S]*)$/.exec(message.text);
    if (!p) return { meta: '', text: message.text };
    return { meta: 'to ' + (p[1] === 'Christian' ? 'you' : p[1]) + (p[2] === 'T-000' ? '' : ' · ' + p[2]), text: p[3] };
  }
  const shows = (thread, f) => f === 'all' || thread.messages.some(m => f === 'newsroom' ? isNewsroom(m.author) : m.author === f);
  function hint(thread) {
    if (thread.messages.some(m => isNewsroom(m.author))) return 'Tell the newsroom team something. They read this between steps. Send only the word stop to halt them.';
    if (thread.repo.endsWith('-muse')) return 'Nobody is alerted in this repo, so tell Muse to look.';
    return 'Start with @claude or @codex to ask one of them. Without that, nobody is alerted.';
  }

  function messageNode(m) {
    const { meta, text } = parse(m), node = el('div', 'ar-msg' + (m.author === 'you' ? ' ar-mine' : '')), head = el('div', 'ar-head');
    head.append(el('span', 'ar-who ar-' + (isNewsroom(m.author) ? 'newsroom' : m.author), LABELS[m.author] || 'Other'), el('span', 'ar-meta', [meta, ago(m.at)].filter(Boolean).join(' · ')));
    if (/^https:\/\/github\.com\//.test(m.url || '')) {
      const a = el('a', 'ar-link', '↗'); a.href = m.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.setAttribute('aria-label', 'Open on GitHub'); head.append(a);
    }
    node.append(head, el('p', 'ar-text', text || '(no text)'));
    return node;
  }
  function replyNode(thread) {
    const box = el('div', 'ar-reply');
    if (!drafts.has(thread.key)) {
      const open = el('button', 'ar-btn', 'Reply'); open.onclick = () => { drafts.set(thread.key, ''); render(); $('ar-in-' + thread.key)?.focus(); };
      box.append(open); return box;
    }
    const input = el('textarea', 'ar-input'), send = el('button', 'ar-btn ar-send', 'Send'), cancel = el('button', 'ar-btn', 'Cancel'), error = el('span', 'ar-error');
    input.id = 'ar-in-' + thread.key; input.rows = 3; input.maxLength = 5000; input.placeholder = hint(thread); input.value = drafts.get(thread.key);
    input.setAttribute('aria-label', 'Reply in ' + (thread.title || thread.key));
    input.oninput = () => drafts.set(thread.key, input.value);
    cancel.onclick = () => { drafts.delete(thread.key); render(); };
    send.onclick = async () => {
      if (!input.value.trim()) return;
      send.disabled = true; error.textContent = '';
      try {
        const r = await fetch('/agents/replies', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-HQ-Room': '1' }, body: JSON.stringify({ repo: thread.repo, number: thread.number, body: input.value.trim() }) });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "The reply wasn't posted.");
        drafts.delete(thread.key); await load();
      } catch (e) { error.textContent = e.message; send.disabled = false; }
    };
    box.append(input, send, cancel, error);
    return box;
  }
  function threadNode(thread) {
    const card = el('section', 'ar-thread'), hidden = expanded.has(thread.key) ? 0 : Math.max(0, thread.messages.length - RECENT);
    card.append(el('h3', '', thread.title || '#' + thread.number), el('p', 'ar-sub', thread.repo.split('/')[1] + ' #' + thread.number + ' · last message ' + ago(thread.lastAt)));
    if (hidden) { const more = el('button', 'ar-btn', 'Show ' + hidden + ' earlier'); more.onclick = () => { expanded.add(thread.key); render(); }; card.append(more); }
    thread.messages.slice(hidden).forEach(m => card.append(messageNode(m)));
    card.append(replyNode(thread));
    return card;
  }
  function render() {
    $('ar-filters').replaceChildren(...FILTERS.map(([key, label]) => {
      const b = el('button', 'ar-btn' + (key === filter ? ' ar-on' : ''), label); b.setAttribute('aria-pressed', String(key === filter)); b.onclick = () => { filter = key; render(); }; return b;
    }));
    if (!board) return;
    const threads = board.threads.filter(t => shows(t, filter));
    $('ar-threads').replaceChildren(...(threads.length ? threads.map(threadNode) : [el('p', 'ar-sub', 'Nothing in the last 7 days.')]));
  }
  async function load() {
    const call = ++latest;
    if (!board) $('ar-status').textContent = 'Loading…';
    try {
      const r = await fetch('/agents/board', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(20000) });
      const data = await r.json().catch(() => ({}));
      if (call !== latest) return;
      if (!r.ok) throw new Error(data.setup ? 'Almost ready. Add the GitHub token in Cloudflare as the secret AGENT_ROOM_GITHUB_TOKEN and the room fills in.' : data.error || "The room couldn't be loaded. Refresh HQ to sign in again.");
      board = data;
      $('ar-status').textContent = data.unavailable.length ? "Couldn't read " + data.unavailable.map(x => x.split('/')[1]).join(', ') + '. The token may not cover it.' : '';
      if (typeof markHealth === 'function') markHealth('Agent Room', true);
    } catch (e) {
      if (call !== latest) return;
      $('ar-status').textContent = e.message;
      if (typeof markHealth === 'function') markHealth('Agent Room', false, e.message);
    }
    // Don't rebuild the page under someone who is typing.
    if (!(document.activeElement && document.activeElement.classList?.contains('ar-input'))) render();
  }
  root.AgentRoom = {
    parse, ago, hint, load,
    open() { render(); load(); clearInterval(timer); timer = setInterval(() => { if (document.visibilityState === 'visible') load(); }, REFRESH_MS); },
    close() { clearInterval(timer); timer = null; },
  };
})(typeof window === 'undefined' ? globalThis : window);
