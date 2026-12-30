/* The website desk: run ocscanner.media from HQ (Newsroom: To approve, Write, On the site, Banner & ticker).
 *
 * Everything here reads and writes Command Center through /site/* (hq-worker.js). Command Center holds the
 * stories, checks the sign-in again and keeps the audit log; nothing is published from this page alone.
 * The one thing kept on this device is the story being typed, so a dropped connection can't lose it.
 */
(function (root) {
  'use strict';
  const ADMIN = 'https://admin.ocscanner.media', SITE = 'https://ocscanner.media', DRAFT_KEY = 'ocs-site-desk-v1';

  // ── Story text: a small set of marks in a text box ⇄ the HTML and editor document Command Center stores ──
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
  const INLINE = /\[([^\]\n]+)\]\((https?:\/\/[^\s()]+(?:\([^\s()]*\)[^\s()]*)*)\)|\*\*(\S(?:[^\n]*?\S)?)\*\*|\*(?!\*)([^\s*](?:[^*\n]*[^\s*])?)\*(?!\*)/;

  function inline(text, marks = []) {
    const out = [];
    for (let rest = text; rest;) {
      const m = INLINE.exec(rest);
      const plain = m ? rest.slice(0, m.index) : rest;
      if (plain) out.push({ type: 'text', text: plain, ...(marks.length ? { marks } : {}) });
      if (!m) break;
      if (m[1]) out.push(...inline(m[1], [...marks, { type: 'link', attrs: { href: m[2] } }]));
      else out.push(...inline(m[3] || m[4], [...marks, { type: m[3] ? 'bold' : 'italic' }]));
      rest = rest.slice(m.index + m[0].length);
    }
    return out;
  }
  function paragraph(lines) {
    const content = [];
    lines.forEach((line, i) => { if (i) content.push({ type: 'hardBreak' }); content.push(...inline(line)); });
    return { type: 'paragraph', content };
  }
  /** Blank lines split paragraphs; ## and ### headings, - and 1. lists, > quotes, **bold**, *italic*, [words](https://…). */
  function textToDoc(text) {
    const content = [];
    for (const block of String(text).replace(/\r/g, '').split(/\n[ \t]*\n+/)) {
      const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
      if (!lines.length) continue;
      const head = lines.length === 1 && /^(#{2,3})\s+(.+)$/.exec(lines[0]);
      const list = (re, type) => lines.every((l) => re.test(l)) && content.push({ type, content: lines.map((l) => ({ type: 'listItem', content: [paragraph([l.replace(re, '')])] })) });
      if (head) content.push({ type: 'heading', attrs: { level: head[1].length }, content: inline(head[2]) });
      else if (!(list(/^[-•]\s+/, 'bulletList') || list(/^\d{1,3}[.)]\s+/, 'orderedList'))) {
        if (lines.every((l) => /^>\s*\S/.test(l))) content.push({ type: 'blockquote', content: [paragraph(lines.map((l) => l.replace(/^>\s*/, '')))] });
        else content.push(paragraph(lines));
      }
    }
    return { type: 'doc', content };
  }
  const WRAP = { paragraph: 'p', bulletList: 'ul', orderedList: 'ol', listItem: 'li', blockquote: 'blockquote' };
  function docToHtml(node) {
    if (node.type === 'text') return (node.marks || []).reduceRight((html, m) => m.type === 'link' ? `<a href="${esc(m.attrs.href)}">${html}</a>` : m.type === 'bold' ? `<strong>${html}</strong>` : `<em>${html}</em>`, esc(node.text));
    if (node.type === 'hardBreak') return '<br>';
    const inner = (node.content || []).map(docToHtml).join('');
    if (node.type === 'doc') return inner;
    const tag = node.type === 'heading' ? 'h' + node.attrs.level : WRAP[node.type];
    return `<${tag}>${inner}</${tag}>`;
  }
  const textToHtml = (text) => docToHtml(textToDoc(text));
  // Same story, whatever the spelling: Command Center adds rel/target to links and writes some characters differently.
  const plainHtml = (html) => html.replace(/<br\s*\/?>/gi, '<br>').replace(/<a\b[^>]*?\bhref="([^"]*)"[^>]*>/gi, '<a href="$1">').replace(/>([^<]*)</g, (m, t) => '>' + esc(unesc(t)) + '<').replace(/<p><\/p>/g, '').replace(/>\s+</g, '><').trim();
  /** The story as text for the box, or null when it has photos or formatting the box can't keep. */
  function htmlToText(html) {
    const text = String(html).replace(/>\s+</g, (m) => (/^>\s*\n\s*<$/.test(m) ? '><' : m))
      .replace(/<br\s*\/?>/gi, '\n').replace(/<h([23])>/gi, (m, n) => '#'.repeat(+n) + ' ').replace(/<\/h[23]>/gi, '\n\n')
      .replace(/<ol>([\s\S]*?)<\/ol>/gi, (m, items) => { let n = 0; return items.replace(/<li>(?:<p>)?/gi, () => ++n + '. ') + '\n'; })
      .replace(/<blockquote>([\s\S]*?)<\/blockquote>/gi, (m, q) => q.replace(/<\/?p>/gi, '').split('\n').map((l) => '> ' + l).join('\n') + '\n\n')
      .replace(/<li>(?:<p>)?/gi, '- ').replace(/(?:<\/p>)?<\/li>/gi, '\n').replace(/<\/?ul>/gi, '\n')
      .replace(/<a\b[^>]*?\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, '[$2]($1)').replace(/<\/?strong>/gi, '**').replace(/<\/?em>/gi, '*')
      .replace(/<p>/gi, '').replace(/<\/p>/gi, '\n\n');
    if (/<[a-z/]/i.test(text)) return null;
    const out = unesc(text).replace(/\n{3,}/g, '\n\n').trim();
    return plainHtml(textToHtml(out)) === plainHtml(String(html)) ? out : null;
  }
  const words = (html) => unesc(String(html).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  function summaryOf(text) {
    const first = words(docToHtml({ type: 'doc', content: textToDoc(text).content.filter((b) => b.type === 'paragraph').slice(0, 1) }));
    return first.length <= 280 ? first : first.slice(0, 279).replace(/\s+\S*$/, '') + '…';
  }
  /** One source per line: a link, or a name and a link in any order. */
  function parseSources(text) {
    const sources = [], bad = [];
    for (const line of String(text).split('\n').map((l) => l.trim()).filter(Boolean)) {
      const m = /https?:\/\/\S+/i.exec(line);
      let host = '';
      try { host = new URL(m[0]).hostname.replace(/^www\./, ''); } catch (e) { bad.push(line); continue; }
      const label = line.replace(m[0], '').replace(/^[\s|:,–—-]+|[\s|:,–—-]+$/g, '');
      sources.push({ label: (label || host).slice(0, 180), url: m[0] });
    }
    return { sources, bad };
  }

  // ── Banner and ticker timing (the same rules as Command Center's Breaking news page) ──
  function liveState(item, now) {
    if (item.status !== 'ACTIVE') return 'removed';
    if (item.endsAt && Date.parse(item.endsAt) <= now) return 'ended';
    return item.startsAt && Date.parse(item.startsAt) > now ? 'scheduled' : 'live';
  }
  const RANK = { INFO: 1, WARNING: 2, EMERGENCY: 3 };
  const bannerShowing = (banners, now) => banners.filter((b) => liveState(b, now) === 'live')
    .sort((a, b) => RANK[b.level] - RANK[a.level] || b.updatedAt.localeCompare(a.updatedAt))[0] || null;
  const linkOk = (link) => !link || /^https:\/\/\S+$/i.test(link) || /^\/(?![/\\])\S*$/.test(link);
  /** What a news item becomes in the editor: its headline to rewrite, its link as the source, no copied text. */
  function draftFromItem(item) {
    const headline = words(item.title || '').slice(0, 220), url = /^https?:\/\//i.test(item.url || '') ? item.url : '';
    return { headline, body: item.body || '', sources: item.sources || (url ? `${words(item.source || '') || 'Source'} ${url}` : ''), from: item.body ? '' : headline };
  }

  const core = { textToDoc, textToHtml, htmlToText, summaryOf, parseSources, liveState, bannerShowing, linkOk, draftFromItem };
  if (typeof module === 'object' && module.exports) { module.exports = core; return; }

  // ── Page helpers ──
  const doc = root.document, $ = (id) => doc.getElementById(id);
  function el(tag, props, ...kids) {
    const n = doc.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'on') Object.entries(v).forEach(([ev, fn]) => n.addEventListener(ev, fn));
      else if (k in n && k !== 'list') n[k] = v; else n.setAttribute(k, v);
    }
    n.append(...kids.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false));
    return n;
  }
  const btn = (label, fn, kind = 'quiet') => el('button', { type: 'button', className: 'nr-btn nr-btn-' + kind, on: { click: fn } }, label);
  const when = (iso) => (iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
  const outside = (href, label) => el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, label);
  const inAdmin = (path, label) => outside(ADMIN + path, label || 'Open in Command Center');
  const card = (title, ...kids) => el('section', { className: 'nr-surface nr-desk' }, title && el('div', { className: 'nr-section-head' }, el('h3', {}, title)), kids);
  const field = (label, input) => el('label', {}, label, input);
  const hint = (...t) => el('p', { className: 'nr-help' }, t);

  async function api(path, method = 'GET', body) {
    let r;
    try {
      r = await fetch('/site/' + path, { method, credentials: 'same-origin', cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(30000),
        ...(method === 'GET' ? {} : { headers: { 'Content-Type': 'application/json', 'X-HQ-Site': '1' }, body: JSON.stringify(body || {}) }) });
    } catch (e) { throw new Error(method === 'GET' ? 'Command Center could not be reached. Check your connection.' : 'No answer came back. Refresh to see whether the change went through.'); }
    if (r.type === 'opaqueredirect' || r.status === 401) throw new Error('Your sign-in has expired. Reload HQ, then try again.');
    let data = null;
    try { data = await r.json(); } catch (e) { /* handled below */ }
    if (!r.ok || !data) throw new Error((data && data.error && data.error.message) || 'Command Center could not do that.');
    return data;
  }

  // Story HTML from Command Center or an agent, rebuilt from a short list of tags. Nothing else gets through.
  const TAGS = new Set(['P', 'H2', 'H3', 'H4', 'STRONG', 'EM', 'S', 'U', 'BLOCKQUOTE', 'UL', 'OL', 'LI', 'PRE', 'CODE', 'BR', 'HR', 'FIGURE', 'FIGCAPTION']);
  function safeNodes(html) {
    const walk = (from, to) => {
      for (const n of from.childNodes) {
        if (n.nodeType === 3) { to.append(n.data); continue; }
        if (n.nodeType !== 1 || ['SCRIPT', 'STYLE', 'TEMPLATE', 'IFRAME', 'SVG', 'MATH'].includes(n.nodeName.toUpperCase())) continue;
        const media = n.nodeName === 'IMG' && /^\/api\/(?:admin\/media\/([0-9a-f-]{36})\/content|v1\/media\/([0-9a-f-]{36}))$/i.exec(n.getAttribute('src') || '');
        if (media) { to.append(el('img', { src: `/site/media/${media[1] || media[2]}/content`, alt: n.getAttribute('alt') || '', loading: 'lazy' })); continue; }
        const href = n.nodeName === 'A' && n.getAttribute('href');
        const copy = href && /^https?:\/\//i.test(href) ? outside(href, '') : TAGS.has(n.nodeName) ? doc.createElement(n.nodeName) : null;
        if (copy) to.append(copy);
        walk(n, copy || to);
      }
    };
    const box = el('div', { className: 'sd-body' });
    walk(new DOMParser().parseFromString(String(html || ''), 'text/html').body, box);
    return box;
  }

  // ── State ──
  const VIEWS = { 'site-approve': renderApprove, 'site-write': renderWrite, 'site-live': renderLive, 'site-breaking': renderBreaking };
  let view = null, turn = 0, categories = null, me = null, busy = false, message = null;
  let form = null;
  const box = () => $('nr-view-' + view);
  const blank = () => ({ id: null, version: null, headline: '', body: '', summary: '', categoryId: '', sources: '', photo: null, isBreaking: false, showOnHomepage: true, from: '', article: null, locked: false });

  function say(text, bad, link) { message = text ? { text, bad, link } : null; paint(); }
  function paint() {
    const at = view && box() && box().querySelector('.sd-say');
    if (!at) return;
    at.replaceChildren(...(message ? [message.text, message.link ? ' ' : '', message.link || ''] : []));
    at.className = 'sd-say' + (message ? (message.bad ? ' bad' : ' good') : '');
    at.setAttribute('role', message && message.bad ? 'alert' : 'status');
    if (message) at.scrollIntoView({ block: 'nearest' });
  }
  const show = (...kids) => { box().replaceChildren(el('div', { className: 'sd-say' }), ...kids.flat(Infinity).filter(Boolean)); paint(); };
  /** Runs one change at a time and always says how it ended. */
  async function act(work) {
    if (busy) return;
    busy = true;
    const at = box();
    at.classList.add('sd-busy'); at.inert = true;
    try { await work(); } catch (e) { say(e.message, true); } finally { busy = false; at.classList.remove('sd-busy'); at.inert = false; }
  }
  /** Loads a view's data; ignores the answer if he has moved on. */
  async function load(get, draw) {
    const mine = ++turn;
    show(hint('Loading…'));
    try {
      const data = await get();
      if (mine === turn) draw(data);
    } catch (e) {
      if (mine === turn) { message = { text: e.message, bad: true }; show(btn('Try again', () => open(view))); }
    }
  }
  function open(next, note) {
    if (!VIEWS[next] || !$('nr-view-' + next)) return;
    view = next; message = note || null;
    VIEWS[next]();
  }
  const recount = () => waitingList().catch(() => {});
  const goTo = (next, note) => { root.setNewsroomView(next); if (note) { message = note; paint(); } };
  const sections = async () => (categories || (categories = (await api('categories')).categories));
  const whoAmI = async () => (me || (me = (await api('session')).user));

  /** A button that asks once more, in place, before doing something visitors will see. */
  function confirmBtn(label, question, yes, run, kind = 'primary') {
    const wrap = el('div', { className: 'sd-confirm' });
    const idle = () => wrap.replaceChildren(btn(label, () => {
      wrap.replaceChildren(el('span', {}, question), btn(yes, () => act(run), kind), btn('Go back', idle));
      wrap.querySelector('button').focus();
    }, kind));
    idle();
    return wrap;
  }

  // ── To approve ──
  async function waitingList() {
    const [user, ready, cites, queue] = await Promise.all([whoAmI(), api('ai-candidates?status=READY_FOR_REVIEW&pageSize=50'), api('ai-candidates?status=NEEDS_CITATIONS&pageSize=50'), api('editorial?pageSize=100')]);
    const data = { finished: [...ready.items, ...cites.items], sent: queue.items.filter((a) => a.status === 'SUBMITTED_FOR_REVIEW'), back: queue.items.filter((a) => a.status === 'CHANGES_REQUESTED'),
      approved: queue.items.filter((a) => a.status === 'APPROVED' && a.author.id !== user.id) };
    count(data.finished.length + data.sent.length);
    return data;
  }
  function count(n) {
    root.siteDeskWaiting = n;
    root.dispatchEvent(new Event('sitedesk'));
  }
  const row = (title, meta, ...buttons) => el('article', { className: 'sd-row' }, el('div', {}, el('strong', {}, title), el('p', {}, meta)), el('div', { className: 'sd-acts' }, buttons));

  function renderApprove() {
    load(waitingList, (d) => show(
      card('Finished stories', d.finished.length
        ? d.finished.map((c) => row(c.headline, `From ${c.provider} · ${when(c.createdAt)}${c.status === 'NEEDS_CITATIONS' ? ' · needs sources' : ''}`, btn('Review', () => readCandidate(c), 'primary')))
        : hint('Nothing is waiting. Stories Claude and Codex finish show up here.')),
      card('From contributors', d.sent.length
        ? d.sent.map((a) => row(a.headline, `${a.author.displayName} · sent ${when(a.submittedAt)}`, btn('Review', () => act(() => readArticle(a.id)), 'primary')))
        : hint('No submissions are waiting.'),
      d.approved.length ? [el('h4', {}, 'Approved, not on the site'), d.approved.map((a) => row(a.headline, `${a.author.displayName} · changed ${when(a.updatedAt)}`, btn('Review', () => act(() => readArticle(a.id)))))] : null,
      d.back.length ? hint(`Back with the writer: ${d.back.map((a) => `${a.headline} (${a.author.displayName})`).join(', ')}`) : null)));
  }

  const sourceList = (items) => el('div', { className: 'sd-sources' }, el('h4', {}, 'Sources'), items.length
    ? el('ul', {}, items.map((s) => el('li', {}, /^https?:\/\//i.test(s.url) ? outside(s.url, s.label) : s.label))) : hint('No sources listed.'));
  const reader = (kicker, headline, summary, bodyHtml, sources, ...rest) => el('section', { className: 'nr-surface nr-desk sd-reader' },
    btn('← Back', () => open(view)), el('p', { className: 'sd-kicker' }, kicker), el('h3', { tabIndex: -1 }, headline), summary && el('p', { className: 'sd-summary' }, summary), safeNodes(bodyHtml), sourceList(sources), rest);
  const publishNote = 'This puts it on ocscanner.media now.';

  function sectionPicker(value = '') {
    const pick = el('select', { ariaLabel: 'Section' }, el('option', { value: '' }, 'No section'));
    sections().then((all) => { pick.append(...all.map((c) => el('option', { value: c.id }, c.name))); pick.value = value; }, () => {});
    return pick;
  }
  function notesBox(placeholder) { return el('textarea', { rows: 3, maxLength: 2000, placeholder, ariaLabel: placeholder }); }

  function readCandidate(c) {
    turn++; message = null;
    const section = sectionPicker(), notes = notesBox('Why not? (kept on file)');
    const blocked = c.status !== 'READY_FOR_REVIEW';
    const makeDraft = async () => (await api(`articles/${(await api(`ai-candidates/${c.id}/create-draft`, 'POST')).articleId}`)).article;
    show(reader(`Finished story · ${c.provider}`, c.headline, c.summary, c.proposedBodyHtml || '', c.sourceReferences,
      blocked ? el('div', { className: 'sd-flags' }, el('strong', {}, 'It can’t be approved yet:'), el('ul', {}, c.citationFlags.map((f) => el('li', {}, f))), inAdmin('/ai-queue', 'Fix the sources in Command Center'))
        : el('div', { className: 'sd-acts' }, field('Section', section), confirmBtn('Approve & publish', publishNote, 'Yes, publish', async () => {
          const draft = await makeDraft();
          try { await publish(section.value ? await save(draft, { categoryId: section.value }) : draft); }
          catch (e) { edit(draft, { text: `It’s saved as a draft but didn’t publish: ${e.message}`, bad: true }); }
        }), btn('Edit first', () => act(async () => edit(await makeDraft(), { text: 'It’s a draft now. Nothing is on the site yet.' })))),
      el('details', { className: 'nr-review-details' }, el('summary', {}, 'Turn it down'), notes, btn('Turn down', () => act(async () => {
        if (notes.value.trim().length < 5) throw new Error('Say why in a few words first.');
        await api(`ai-candidates/${c.id}/reject`, 'POST', { notes: notes.value.trim() });
        open('site-approve', { text: 'Turned down.' });
      }), 'danger'))));
    box().querySelector('h3').focus();
  }

  async function readArticle(id) {
    const a = (await api('articles/' + encodeURIComponent(id))).article;
    turn++; message = null;
    const can = (x) => a.allowedActions.includes(x), notes = notesBox('What should the writer change?');
    show(reader(`From ${a.byline || a.author.displayName}${a.category ? ' · ' + a.category.name : ''}`, a.headline, a.summary, a.bodyHtmlSanitized, a.sourceReferences,
      a.featuredMediaId && el('img', { className: 'sd-photo', src: `/site/media/${a.featuredMediaId}/content`, alt: 'Main photo' }),
      el('div', { className: 'sd-acts' }, mayPublish(a) && confirmBtn('Approve & publish', publishNote, 'Yes, publish', () => approveAndPublish(a)), can('edit') && btn('Edit first', () => act(async () => edit(a)))),
      can('request_changes') && el('details', { className: 'nr-review-details' }, el('summary', {}, 'Send it back'), notes, btn('Send back to the writer', () => act(async () => {
        const text = notes.value.trim();
        if (!text) throw new Error('Tell the writer what to change first.');
        await api(`articles/${a.id}/request-changes`, 'POST', { version: a.version, notes: text });
        open('site-approve', { text: 'Sent back with your note.' });
      })))));
    box().querySelector('h3').focus();
  }

  // A contributor's approved story that changed since needs a fresh yes for this exact version before it can go up.
  const mayPublish = (a) => ['publish', 'approve'].some((x) => a.allowedActions.includes(x));
  async function approveAndPublish(a, done) {
    if (a.allowedActions.includes('publish')) await publish(a);
    else {
      const approved = (await api(`articles/${a.id}/approve`, 'POST', { version: a.version })).article;
      try { await publish(approved); } catch (e) { if (form && form.id === a.id) { form = fromArticle(approved); keep(); } goTo('site-approve', { text: `Approved, but it didn’t publish: ${e.message}`, bad: true }); return; }
    }
    if (done) done();
  }
  async function publish(article) {
    const done = (await api(`articles/${article.id}/publish`, 'POST', { version: article.version })).article;
    recount();
    goTo('site-live', { text: 'Published. It reaches the site within a couple of minutes.', link: outside(`${SITE}/post?p=${encodeURIComponent(done.slug)}`, 'View story') });
  }
  /** Saves a story, sending back every field this page doesn't show exactly as it was. */
  async function save(a, changes) {
    const input = {
      headline: a.headline, subtitle: a.subtitle, summary: a.summary, bodyJson: a.bodyJson, bodyHtml: a.bodyHtmlSanitized, slug: a.slug,
      categoryId: a.category ? a.category.id : null, tagNames: a.tags.map((t) => t.name), featuredMediaId: a.featuredMediaId, additionalMediaIds: a.additionalMediaIds,
      isDeveloping: a.isDeveloping, isBreaking: a.isBreaking, byline: a.byline, showOnHomepage: a.showOnHomepage, isFeatured: a.isFeatured,
      seoTitle: a.seoTitle, seoDescription: a.seoDescription, sourceReferences: a.sourceReferences, editorialNotes: a.editorialNotes, changeSummary: 'Edited from HQ', ...changes,
    };
    return a.id ? (await api('articles/' + a.id, 'PUT', { ...input, version: a.version })).article : (await api('articles', 'POST', input)).article;
  }
  const NEW = { id: null, subtitle: null, slug: '', category: null, tags: [], additionalMediaIds: [], isDeveloping: false, byline: null, isFeatured: false, seoTitle: null, seoDescription: null, editorialNotes: null };

  // ── Write ──
  const keep = () => { try { if (form && (form.headline || form.body) && form.dirty) localStorage.setItem(DRAFT_KEY, JSON.stringify(form)); else localStorage.removeItem(DRAFT_KEY); } catch (e) { /* typing still works */ } };
  function restore() {
    try { const saved = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); if (saved && typeof saved.body === 'string') return Object.assign(blank(), saved); } catch (e) { /* start empty */ }
    return blank();
  }
  function fromArticle(a) {
    const body = htmlToText(a.bodyHtmlSanitized);
    return Object.assign(blank(), { id: a.id, version: a.version, headline: a.headline, body: body === null ? '' : body, locked: body === null, summary: a.summary, categoryId: a.category ? a.category.id : '',
      sources: a.sourceReferences.map((s) => `${s.label} ${s.url}`).join('\n'), photo: a.featuredMediaId, isBreaking: a.isBreaking, showOnHomepage: a.showOnHomepage, article: a });
  }
  const mayLeave = () => { if (!form) form = restore(); return !(form.dirty && (form.headline || form.body)) || root.confirm('You have unsaved changes in the story editor. Discard them?'); };
  function edit(article, note) {
    if (!mayLeave()) { say(note ? note.text : 'Your unsaved story is still under Write.', note && note.bad); return; }
    form = fromArticle(article); keep();
    recount();
    goTo('site-write', note);
  }
  /** Starts a story from a news item or alert elsewhere in HQ. */
  function draft(item) {
    if (!mayLeave()) return false;
    form = Object.assign(blank(), draftFromItem(item), { dirty: true }); keep();
    if (typeof root.activateTab === 'function') root.activateTab('newsroom');
    goTo('site-write', { text: form.from ? 'The link is saved as your source. Write the headline and story in your own words.' : 'Nothing is on the site yet. Check it, then add to it.' });
    return true;
  }

  async function saveForm() {
    const f = form, { sources, bad } = parseSources(f.sources);
    if (f.headline.trim().length < 5) throw new Error('The headline needs at least 5 characters.');
    if (!f.locked && !f.body.trim()) throw new Error('Write the story first.');
    if (bad.length) throw new Error(`Each source needs a full link: “${bad[0]}”`);
    const changes = { headline: f.headline.trim(), summary: f.summary.trim() || (f.locked ? '' : summaryOf(f.body)), categoryId: f.categoryId || null, sourceReferences: sources,
      featuredMediaId: f.photo, isBreaking: f.isBreaking, showOnHomepage: f.showOnHomepage, ...(f.locked ? {} : { bodyJson: textToDoc(f.body), bodyHtml: textToHtml(f.body) }) };
    if (f.article) changes.additionalMediaIds = f.article.additionalMediaIds.filter((id) => id !== f.photo);
    const saved = await save(f.article || NEW, changes);
    const now = fromArticle(saved);
    form = Object.assign(now, { from: f.from, body: f.locked ? '' : f.body, locked: f.locked }); // keep his own spacing in the box
    keep();
    return saved;
  }

  function renderWrite() {
    if (!form) form = restore();
    const f = form, mine = ++turn;
    const set = (key) => (ev) => { f[key] = ev.target.type === 'checkbox' ? ev.target.checked : ev.target.value; f.dirty = true; keep(); };
    const input = (key, props) => el(props.rows ? 'textarea' : 'input', { value: f[key], on: { input: set(key) }, ...props });
    const check = (key, label) => el('label', { className: 'sd-check' }, el('input', { type: 'checkbox', checked: f[key], on: { change: set(key) } }), label);
    const section = sectionPicker(f.categoryId);
    section.addEventListener('change', set('categoryId'));
    const photo = el('div', { className: 'sd-photo-row' }), drafts = el('div', {}, hint('Loading…'));
    const drawPhoto = () => photo.replaceChildren(...[f.photo && el('img', { className: 'sd-thumb', src: `/site/media/${f.photo}/content`, alt: 'Main photo' }),
      btn(f.photo ? 'Change photo' : 'Choose a photo', () => pickPhoto(photo, (id) => { f.photo = id; f.dirty = true; keep(); drawPhoto(); }, drawPhoto)),
      f.photo && btn('Remove', () => { f.photo = null; f.dirty = true; keep(); drawPhoto(); })].filter(Boolean));
    drawPhoto();
    show(
      el('form', { className: 'nr-surface nr-desk nr-dossier-form', on: { submit: (e) => e.preventDefault() } },
        el('div', { className: 'nr-section-head' }, el('h3', {}, f.id ? 'Edit story' : 'Write a story'), btn('Start over', () => { if (mayLeave()) { form = blank(); keep(); open('site-write'); } })),
        field('Headline', input('headline', { maxLength: 220, placeholder: 'What happened?' })),
        f.locked ? el('div', { className: 'sd-flags' }, el('strong', {}, 'This story has photos or formatting this box can’t keep.'), hint('You can change everything else here and publish it. ', inAdmin(`/articles/${f.id}`, 'Edit the text in Command Center')))
          : field('Story', input('body', { rows: 14, maxLength: 60000, placeholder: 'Write or paste your story. Leave a blank line between paragraphs.' })),
        f.locked ? null : hint('## makes a heading, - a list, **bold**, and [words](https://link) a link.'),
        field('Sources, one per line', input('sources', { rows: 2, placeholder: 'City of Anaheim https://…' })),
        el('details', { className: 'nr-review-details', open: Boolean(f.photo || f.categoryId || f.isBreaking) }, el('summary', {}, 'Photo, section and homepage'),
          photo, field('Section', section), field('Short summary (optional)', input('summary', { rows: 2, maxLength: 600, placeholder: 'Uses the first paragraph if left empty' })),
          check('isBreaking', 'Mark as breaking'), check('showOnHomepage', 'Show on the homepage')),
        el('div', { className: 'sd-acts' },
          btn('Read it over & publish', () => act(async () => {
            if (f.from && f.headline.trim() === f.from) throw new Error('That’s still the other outlet’s headline. Write your own first.');
            const saved = await saveForm();
            message = null;
            readBack(saved);
          }), 'primary'),
          btn('Save draft', () => act(async () => { await saveForm(); open('site-write', { text: 'Draft saved. Nothing is on the site yet.' }); })))),
      card('Not on the site yet', drafts));
    listDrafts().then((items) => mine === turn && drafts.replaceChildren(...(items.length ? items.map((a) => row(a.headline, `${a.byline || a.author.displayName} · saved ${when(a.updatedAt)}`,
      btn('Open', () => act(async () => { if (a.id !== form.id || form.dirty) edit((await api('articles/' + a.id)).article); })),
      a.status !== 'SCHEDULED' && confirmBtn('Delete', 'Archive this story?', 'Yes, archive', async () => {
        await api(`articles/${a.id}/archive`, 'POST', { version: a.version });
        if (form.id === a.id) { form = blank(); keep(); }
        open('site-write', { text: 'Archived. Command Center keeps a copy.' });
      }, 'danger'))) : [hint('No drafts.')])), (e) => mine === turn && drafts.replaceChildren(hint(e.message)));
  }
  async function listDrafts() {
    const [user, a, b, c] = await Promise.all([whoAmI(), api('articles?status=DRAFT&pageSize=50'), api('articles?status=CHANGES_REQUESTED&pageSize=50'), api('articles?status=APPROVED&pageSize=50')]);
    // A contributor's unfinished drafts stay theirs until they send them in; approved ones are under To approve.
    return [...a.items, ...b.items, ...c.items].filter((x) => x.author.id === user.id).sort((x, y) => y.updatedAt.localeCompare(x.updatedAt));
  }
  function readBack(a) {
    turn++;
    show(reader(a.category ? a.category.name : 'No section', a.headline, a.summary, a.bodyHtmlSanitized, a.sourceReferences,
      a.featuredMediaId && el('img', { className: 'sd-photo', src: `/site/media/${a.featuredMediaId}/content`, alt: 'Main photo' }),
      mayPublish(a)
        ? el('div', { className: 'sd-acts' }, confirmBtn('Publish', publishNote, 'Yes, publish', () => approveAndPublish(a, () => { form = blank(); keep(); })), btn('Keep editing', () => open('site-write')))
        : hint('This one can’t be published from here. ', inAdmin(`/articles/${a.id}`))));
    box().querySelector('h3').focus();
  }
  function pickPhoto(at, done, cancel) {
    const grid = el('div', { className: 'sd-grid' }, hint('Loading photos…'));
    at.replaceChildren(grid, el('div', { className: 'sd-acts' }, btn('Cancel', cancel), inAdmin('/media', 'Add a photo in Command Center')));
    api('media?pageSize=24').then(({ items }) => {
      const ok = items.filter((m) => !m.rights || m.rights.clearance !== 'DO_NOT_USE');
      grid.replaceChildren(...(ok.length ? ok.map((m) => el('button', { type: 'button', className: 'sd-pick', title: m.caption || m.originalFilename, ariaLabel: m.altText || m.originalFilename, on: { click: () => done(m.id) } }, el('img', { src: `/site/media/${m.id}/content`, alt: '', loading: 'lazy' }))) : [hint('No photos in the library yet.')]));
    }, (e) => grid.replaceChildren(hint(e.message)));
  }

  // ── On the site ──
  function renderLive() {
    load(() => Promise.all([api('homepage'), api('articles?status=SCHEDULED&pageSize=50')]), ([{ stories }, planned]) => show(
      planned.items.length ? card('Scheduled', planned.items.map((a) => row(a.headline, `Goes up ${when(a.scheduledFor)}`, inAdmin(`/articles/${a.id}`)))) : null,
      card('On the site', stories.length ? stories.map((s) => {
        const flip = (key, label) => el('label', { className: 'sd-check' }, el('input', { type: 'checkbox', checked: s[key], on: { change: (ev) => act(async () => {
          const on = ev.target.checked;
          try { await api('homepage/' + s.id, 'PATCH', { version: s.version, [key]: on }); } catch (e) { ev.target.checked = !on; throw e; }
          open('site-live', { text: `Saved: ${label.toLowerCase()} is ${on ? 'on' : 'off'}.` });
        }) } }), label);
        const off = async () => (await api(`articles/${s.id}/unpublish`, 'POST', { version: s.version })).article;
        return el('article', { className: 'sd-row sd-live' }, el('div', {}, el('strong', {}, outside(`${SITE}/post?p=${encodeURIComponent(s.slug)}`, s.headline)), el('p', {}, [s.categoryName, when(s.publishedAt)].filter(Boolean).join(' · ')),
          el('div', { className: 'sd-flips' }, flip('isFeatured', 'Lead story'), flip('showOnHomepage', 'On the homepage'), flip('isBreaking', 'Breaking'))),
        el('div', { className: 'sd-acts' }, confirmBtn('Edit', 'It comes off the site until you publish it again.', 'Take it down & edit', async () => { if (mayLeave()) { form = blank(); edit(await off(), { text: 'It’s off the site. Publish it again when you’re done.' }); } }, 'quiet'),
          confirmBtn('Take down', 'Take it off the site?', 'Yes, take it down', async () => { await off(); open('site-live', { text: 'Taken down. It’s kept under Write, or To Approve if someone else wrote it.' }); }, 'danger')));
      }) : hint('No stories are live from Command Center.'), hint('Older stories kept as files on the site aren’t listed here.'))));
  }

  // ── Banner & ticker ──
  const LEVELS = { EMERGENCY: 'Emergency (red)', WARNING: 'Warning (amber)', INFO: 'Notice (blue)' }, KINDS = { ALERT: 'Breaking', INFO: 'Normal' };
  const HOURS = [['1', '1 hour'], ['3', '3 hours'], ['6', '6 hours'], ['12', '12 hours'], ['24', '24 hours'], ['72', '3 days'], ['', 'Until I take it down']];
  const up = 'Visitors see it within about two minutes.';
  function renderBreaking() {
    load(() => api('site-content'), ({ banners, ticker }) => {
      const now = Date.now(), showing = bannerShowing(banners, now);
      const current = (items) => items.filter((i) => ['live', 'scheduled'].includes(liveState(i, now)));
      const line = (kind, i, tag) => row(i.headline || i.text, `${tag} · ${liveState(i, now) === 'scheduled' ? 'starts ' + when(i.startsAt) : i.endsAt ? 'comes down ' + when(i.endsAt) : 'stays up until you take it down'}`,
        confirmBtn('Take down', 'Take it off the site?', 'Yes, take it down', async () => { await api(`site-content/${kind}/${i.id}/archive`, 'POST'); open('site-breaking', { text: 'Taken down. It leaves the site within about two minutes.' }); }, 'danger'));
      const b = current(banners), t = current(ticker);
      show(card('Banner', b.length ? b.map((i) => line('banners', i, LEVELS[i.level].replace(/ \(.*/, '') + (showing && i.id === showing.id ? ', showing now' : liveState(i, now) === 'live' ? ', behind a more serious one' : ''))) : hint('No banner is up.'), postForm('banners')),
        card('Ticker lines', t.length ? t.map((i) => line('ticker', i, KINDS[i.kind])) : hint('No added lines are up.'), postForm('ticker')),
        hint('To change something that’s up, take it down and post it again, or ', inAdmin('/breaking', 'edit it in Command Center'), '.'));
    });
  }
  function postForm(kind) {
    const banner = kind === 'banners';
    const level = el('select', {}, Object.entries(banner ? LEVELS : KINDS).map(([value, label]) => el('option', { value }, label)));
    level.value = banner ? 'WARNING' : 'INFO';
    const text = el('input', { maxLength: banner ? 160 : 200, placeholder: banner ? 'Evacuation order for Silverado Canyon' : 'Southbound 5 closed at Jamboree' });
    const more = banner && el('textarea', { rows: 2, maxLength: 600 }), link = el('input', { placeholder: '/live or https://…' });
    const hours = el('select', {}, HOURS.map(([value, label]) => el('option', { value }, label)));
    hours.value = banner ? '6' : '12';
    const checked = el('input', { type: 'checkbox' }), tick = el('label', { className: 'sd-check' }, checked, 'I checked this with an official source or saw it myself');
    const sure = () => { tick.hidden = level.value === 'INFO'; };
    level.addEventListener('change', sure); sure();
    const post = async () => {
      const value = text.value.trim(), url = link.value.trim();
      if (value.length < 3) throw new Error(banner ? 'Write the headline first.' : 'Write the line first.');
      if (!linkOk(url)) throw new Error('Links must start with https:// or be a page on the site, such as /live.');
      if (level.value !== 'INFO' && !checked.checked) throw new Error('Tick the box to say you checked it first.');
      const shared = { url: url || null, startsAt: null, endsAt: hours.value ? new Date(Date.now() + hours.value * 3600000).toISOString() : null };
      await api('site-content/' + kind, 'POST', banner ? { ...shared, headline: value, body: more.value.trim() || null, level: level.value } : { ...shared, text: value, kind: level.value, priority: 0 });
      open('site-breaking', { text: (banner ? 'The banner is up. ' : 'The line is in the ticker. ') + up });
    };
    return el('details', { className: 'nr-review-details sd-new' }, el('summary', {}, banner ? 'Put up a banner' : 'Add a line'),
      field(banner ? 'How serious is it?' : 'Kind', level), field(banner ? 'Headline' : 'Text', text), more && field('Details (optional)', more), field('Link (optional)', link), field('Take it down after', hours), tick,
      confirmBtn(banner ? 'Put it on the site' : 'Add it to the ticker', 'This goes on every page of ocscanner.media.', 'Yes, post it', post));
  }

  root.SiteDesk = {
    open, draft, isView: (v) => Boolean(VIEWS[v]),
    /** How many stories are waiting, for the sidebar and Briefing. Quiet when Command Center can't be reached. */
    peek() { if (root.location.hostname === 'hq.ocscanner.media') recount(); },
  };
})(typeof window === 'undefined' ? globalThis : window);
