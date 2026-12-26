/* Agent Room: the AI agents' conversations, newest activity on top. Owner only (HQ). Data: hq-worker.js /agents/*. */
(function (root) {
  'use strict';
  const NEWSROOM = ['lead', 'scout', 'researcher', 'writer', 'reviewer', 'partnerships', 'digest'];
  /* The whole team: handle, job and limits. Edit here and the room follows. */
  const AGENTS = [
    { key: 'you', name: 'You', runs: 'Owner', job: 'Sets the priorities, approves posts in Command Center, and is the only one who merges and publishes.' },
    { key: 'claude', name: 'Claude', handle: '@claude', runs: 'Claude', job: 'Confirms facts, reviews every pull request and story, and answers questions here.', limit: "Reads and comments only. Can't change code from this room." },
    { key: 'codex', name: 'Codex', handle: '@codex', runs: 'Codex', job: 'Builds Command Center and HQ, drafts stories, and makes graphics.', limit: 'Works on its own pull requests, which you merge.' },
    { key: 'muse', name: 'Muse', handle: '@muse', runs: 'Meta AI', job: 'Plans Facebook and Instagram posts and suggests ideas from published stories.', limit: "Reads its repo only when you open Muse and ask it to look, so an @muse message waits until then. Doesn't post or schedule." },
    { key: 'lead', name: 'Lead', runs: 'Newsroom, on Claude', job: 'Runs each shift, hands work to the team, and is the one who talks to you.' },
    { key: 'scout', name: 'Scout', runs: 'Newsroom, on Claude', job: 'Brings up to three story ideas to pick from.' },
    { key: 'researcher', name: 'Researcher', runs: 'Newsroom, on Claude', job: 'Finds the facts and cites a source for each one.' },
    { key: 'writer', name: 'Writer', runs: 'Newsroom, on Claude', job: "Drafts the story and captions when Codex can't, only from confirmed facts." },
    { key: 'reviewer', name: 'Reviewer', runs: 'Newsroom, on Claude', job: 'Scores each draft and lists fixes. Never edits it.' },
    { key: 'partnerships', name: 'Partnerships', runs: 'Newsroom, on Claude', job: 'Writes sponsor pitches and posts, and merch and website promos.' },
    { key: 'digest', name: 'AI digest', runs: 'IntelHQ, 8 AM, 2 PM and 9 PM', job: 'Posts its Orange County note and official SoCal items as tips for the daily news scan.', limit: 'Tips only. The scan confirms each one at an official source.' },
  ];
  const LABELS = { other: 'Other', ...Object.fromEntries(AGENTS.map(a => [a.key, a.name])) };
  const HANDLES = AGENTS.filter(a => a.handle).map(a => a.handle);
  const FILTERS = [['all', 'Everyone'], ['newsroom', 'Newsroom'], ['claude', 'Claude'], ['codex', 'Codex'], ['muse', 'Muse'], ['you', 'You']];
  const REFRESH_MS = 60000, RECENT = 6;
  let board = null, filter = 'all', timer = null, latest = 0, ask = { to: 'claude', text: '', open: false, busy: false, note: '' };
  const expanded = new Set(), drafts = new Map(), notes = new Map(); // Drafts, open reply boxes and sent notes survive a refresh.

  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const isNewsroom = a => NEWSROOM.includes(a);
  function ago(iso, now = Date.now()) {
    const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60000));
    return m < 1 ? 'just now' : m < 60 ? m + 'm ago' : m < 2880 ? Math.round(m / 60) + 'h ago' : Math.round(m / 1440) + 'd ago';
  }
  /* "Writer to Reviewer (T-001): text" → who it's to, the task, and the text on its own. */
  function parse(message) {
    const p = /^\w+ to ([\w ]+) \((T-\d+)\):\s*([\s\S]*)$/.exec(message.text);
    if (!p || !(isNewsroom(message.author) || ['codex', 'muse'].includes(message.author))) return { meta: '', text: message.text };
    return { meta: 'to ' + (p[1] === 'Christian' ? 'you' : p[1]) + (p[2] === 'T-000' ? '' : ' · ' + p[2]), text: p[3] };
  }
  const shows = (thread, f) => f === 'all' || thread.messages.some(m => f === 'newsroom' ? isNewsroom(m.author) : m.author === f);
  function hint(thread) {
    if (thread.messages.some(m => isNewsroom(m.author))) return 'Tell the newsroom team something. They read this between steps. Send only the word stop to halt them.';
    if (thread.repo.endsWith('-muse')) return 'Muse reads this repo only when you open Muse and ask it to look.';
    return 'Start with @claude or @codex to reach one of them. Without a handle, nobody is alerted.';
  }

  /* Put a handle at the front of a message, once. */
  function withHandle(text, handle) {
    const rest = String(text || '').replace(/^\s*(@(claude|codex|muse)\b[\s,:]*)+/i, '');
    return handle + ' ' + rest;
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
      const open = el('button', 'ar-btn', 'Reply'); open.onclick = () => { drafts.set(thread.key, ''); notes.delete(thread.key); render(); $('ar-in-' + thread.key)?.focus(); };
      box.append(open); if (notes.has(thread.key)) box.append(el('span', 'ar-meta', notes.get(thread.key))); return box;
    }
    const input = el('textarea', 'ar-input'), send = el('button', 'ar-btn ar-send', 'Send'), cancel = el('button', 'ar-btn', 'Cancel'), error = el('span', 'ar-error');
    input.id = 'ar-in-' + thread.key; input.rows = 3; input.maxLength = 5000; input.placeholder = hint(thread); input.value = drafts.get(thread.key);
    input.setAttribute('aria-label', 'Reply in ' + (thread.title || thread.key));
    input.oninput = () => drafts.set(thread.key, input.value);
    cancel.onclick = () => { drafts.delete(thread.key); render(); };
    /* One tap puts a handle in front, so a phone reply still reaches the right agent. */
    const tags = el('div', 'ar-tags');
    (thread.repo.endsWith('-muse') ? ['@muse'] : ['@claude', '@codex']).forEach(h => {
      const t = el('button', 'ar-btn ar-tagbtn', h); t.type = 'button'; t.setAttribute('aria-label', 'Address this reply to ' + h);
      t.onclick = () => { input.value = withHandle(input.value, h); drafts.set(thread.key, input.value); input.focus(); };
      tags.append(t);
    });
    send.onclick = async () => {
      if (!input.value.trim()) return;
      send.disabled = true; error.textContent = '';
      try {
        await post('/agents/replies', { repo: thread.repo, number: thread.number, body: input.value.trim() });
        const sent = input.value.trim(); drafts.delete(thread.key);
        if (/(^|\s)@muse\b/i.test(sent)) notes.set(thread.key, 'Posted. Muse sees it the next time you open Muse and ask it to look.');
        await load();
      } catch (e) { error.textContent = e.message; send.disabled = false; }
    };
    box.append(tags, input, send, cancel, error);
    return box;
  }
  async function post(path, body) {
    const r = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-HQ-Room': '1' }, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || "That wasn't posted.");
    return data;
  }
  /* What needs you: newsroom questions and finished work, tasks labeled for you, and pull requests ready to merge. */
  function waitingNode(item) {
    const row = el('div', 'ar-wait'), what = el('div', 'ar-wait-text');
    const label = { newsroom: 'Newsroom', task: 'Your task', merge: 'Ready to merge' }[item.kind] || 'For you';
    what.append(el('span', 'ar-tag', label), el('span', '', item.text), el('span', 'ar-meta', [item.task && item.task !== 'T-000' ? item.task : item.kind === 'newsroom' ? '' : item.repo.split('/')[1] + ' #' + item.number, ago(item.at)].filter(Boolean).join(' · ')));
    row.append(what);
    const go = (text, act) => { const b = el('button', 'ar-btn', text); b.onclick = () => act(b); row.append(b); };
    if (item.kind === 'newsroom') {
      go('Reply', () => { const key = item.repo + '#' + item.number; if (!drafts.get(key)) drafts.set(key, item.task + ': '); filter = 'all'; render(); const box = $('ar-in-' + key); box?.scrollIntoView({ block: 'center' }); box?.focus(); });
      go('Got it', async b => { b.disabled = true; try { await post('/agents/replies', { repo: item.repo, number: item.number, body: item.task + ': got it.' }); await load(); } catch (e) { b.disabled = false; $('ar-status').textContent = e.message; } });
    } else if (/^https:\/\/github\.com\//.test(item.url || '')) {
      const a = el('a', 'ar-btn', 'Open'); a.href = item.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; row.append(a);
    }
    return row;
  }
  function topNode() {
    const box = el('section', 'ar-top'), items = board?.waiting || [];
    box.append(el('h3', '', items.length ? 'Needs you (' + items.length + ')' : 'Nothing needs you'));
    items.forEach(i => box.append(waitingNode(i)));
    return box;
  }
  function askNode() {
    const box = el('section', 'ar-ask');
    if (!ask.open) {
      const b = el('button', 'ar-btn ar-send', 'Message @claude or @codex'); b.onclick = () => { ask.open = true; ask.note = ''; render(); $('ar-ask-in')?.focus(); };
      box.append(b); if (ask.note) box.append(el('span', 'ar-meta', ask.note)); return box;
    }
    const who = el('div', 'ar-filters');
    [['claude', '@claude'], ['codex', '@codex']].forEach(([key, label]) => { const b = el('button', 'ar-btn' + (ask.to === key ? ' ar-on' : ''), label); b.setAttribute('aria-pressed', String(ask.to === key)); b.onclick = () => { ask.to = key; render(); }; who.append(b); });
    const input = el('textarea', 'ar-input'); input.id = 'ar-ask-in'; input.rows = 4; input.maxLength = 5000; input.value = ask.text;
    input.placeholder = ask.to === 'claude' ? 'Ask Claude a question or for a review. Claude answers here but can\'t change code from this box.' : 'Give Codex a question or a build task.';
    input.setAttribute('aria-label', 'Message'); input.oninput = () => { ask.text = input.value; };
    const send = el('button', 'ar-btn ar-send', 'Send'), cancel = el('button', 'ar-btn', 'Cancel'), error = el('span', 'ar-error', ask.note);
    send.disabled = ask.busy;
    cancel.onclick = () => { ask = { ...ask, open: false, note: '' }; render(); };
    send.onclick = async () => {
      if (!ask.text.trim() || ask.busy) return;
      ask.busy = true; send.disabled = true; error.textContent = '';
      try { const r = await post('/agents/ask', { to: ask.to, body: ask.text.trim() }); ask = { to: ask.to, text: '', open: false, busy: false, note: 'Sent as #' + r.number + '. Answers show up below.' }; await load(); render(); }
      catch (e) { ask.busy = false; ask.note = e.message; error.textContent = e.message; send.disabled = false; }
    };
    const actions = el('div', 'ar-reply'); actions.append(input, send, cancel, error);
    box.append(who, actions); return box;
  }
  /* The count beside Agent Room in the menus. */
  function badge() {
    const n = board?.waiting?.length || 0;
    root.agentRoomWaiting = n;
    document.querySelectorAll('#sidenav [data-badge="agents"]').forEach(b => { b.textContent = n || ''; b.className = 'sn-badge' + (n ? ' amber' : ''); });
    const menu = $('agents-badge'); if (menu) { menu.textContent = n || ''; menu.style.display = n ? '' : 'none'; }
  }

  /* "Your team" at the top of the room: everyone's handle, job and limits. Open until you close it. */
  function rosterNode() {
    const box = el('details', 'ar-roster'), list = el('div', 'ar-roster-list');
    let open = true; try { open = localStorage.getItem('ocs-ar-team') !== 'closed'; } catch (e) {}
    box.open = open;
    box.addEventListener('toggle', () => { try { localStorage.setItem('ocs-ar-team', box.open ? 'open' : 'closed'); } catch (e) {} });
    box.append(el('summary', '', 'Your team (' + AGENTS.length + ')'));
    box.append(el('p', 'ar-meta ar-howto', 'Write @claude or @codex in a reply or a new message to reach them. Newsroom roles run on Claude; the Lead reads replies in its room between steps.'));
    AGENTS.forEach(a => {
      const row = el('div', 'ar-person'), head = el('div', 'ar-head');
      head.append(el('span', 'ar-who ar-' + (isNewsroom(a.key) ? 'newsroom' : a.key), a.name));
      if (a.handle) head.append(el('code', 'ar-handle', a.handle));
      head.append(el('span', 'ar-meta', a.runs));
      row.append(head, el('p', 'ar-text', a.job));
      if (a.limit) row.append(el('p', 'ar-meta', a.limit));
      list.append(row);
    });
    box.append(list, el('p', 'ar-meta ar-howto', 'Command Center is not an agent. It is the only thing that posts to Facebook, Instagram and the website, and only what you approve.'));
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
    if (!$('ar-roster').firstChild) $('ar-roster').append(rosterNode());
    $('ar-filters').replaceChildren(...FILTERS.map(([key, label]) => {
      const b = el('button', 'ar-btn' + (key === filter ? ' ar-on' : ''), label); b.setAttribute('aria-pressed', String(key === filter)); b.onclick = () => { filter = key; render(); }; return b;
    }));
    if (!board) return;
    $('ar-top').replaceChildren(topNode(), askNode());
    const threads = board.threads.filter(t => shows(t, filter));
    $('ar-threads').replaceChildren(...(threads.length ? threads.map(threadNode) : [el('p', 'ar-sub', 'Nothing in the last 7 days.')]));
  }
  async function load() {
    const call = ++latest; let setup = false;
    if (!board) $('ar-status').textContent = 'Loading…';
    try {
      const r = await fetch('/agents/board', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(20000) });
      const data = await r.json().catch(() => ({}));
      if (call !== latest) return;
      if (data.setup) setup = true; // Waiting for the owner, not a failing source.
      if (!r.ok) throw new Error(data.setup ? 'Almost ready. Add the GitHub token in Cloudflare as the secret AGENT_ROOM_GITHUB_TOKEN and the room fills in.' : data.error || "The room couldn't be loaded. Refresh HQ to sign in again.");
      board = data; badge();
      $('ar-status').textContent = data.unavailable.length ? "Couldn't read " + data.unavailable.map(x => x.split('/')[1]).join(', ') + '. The token may not cover it.' : '';
      if (typeof markHealth === 'function') markHealth('Agent Room', true);
    } catch (e) {
      if (call !== latest) return;
      $('ar-status').textContent = e.message;
      if (!setup && typeof markHealth === 'function') markHealth('Agent Room', false, e.message);
    }
    // Don't rebuild the page under someone who is typing.
    if (!(document.activeElement && document.activeElement.classList?.contains('ar-input'))) render();
  }
  root.AgentRoom = {
    parse, ago, hint, load, withHandle, AGENTS, LABELS, HANDLES,
    open() { render(); load(); clearInterval(timer); timer = setInterval(() => { if (document.visibilityState === 'visible') load(); }, REFRESH_MS); },
    close() { clearInterval(timer); timer = null; },
    /* One quiet read when HQ opens, so the menu can show a count. */
    peek() { if (!board) load().catch(() => {}); },
  };
})(typeof window === 'undefined' ? globalThis : window);
