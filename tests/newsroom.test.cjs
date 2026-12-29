/* Run with: node --test tests/newsroom.test.cjs
 * Synthetic examples only. The VM exercises the real script and public UI
 * handlers with a minimal DOM; it is not a browser layout test. */
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const assert = require('node:assert/strict');
const { test } = require('node:test');

const root = process.env.INTELHQ_TEST_ROOT || join(__dirname, '..');
const html = readFileSync(join(root, 'hq.html'), 'utf8');
const js = readFileSync(join(root, 'newsroom.js'), 'utf8').replace(/\}\)\(\);\s*$/,
  'globalThis.inspect = { normalizeState, reviewQueueStories, captureStory, sourceLinesForStory, buildPublishReadyArticle, snapshot: () => state };})();');
const key = 'intelHQ-newsroom-v1';

const notice = {
  id: 'road', title: 'Overnight closure on Oak Street', topic: 'Orange County',
  priority: 'routine', status: 'review', confidence: 'verified', source: 'https://city.example/notice',
  notes: 'Public Works says the westbound lane will close overnight for resurfacing.',
  research: { known: 'One westbound lane will close overnight.' }, updatedAt: '2026-12-04T01:00:00Z'
};
const discovery = {
  ...notice, id: 'discovery-brief', confidence: 'corroborated',
  discoveryIds: ['signal-a','signal-b'], notes: 'Discovered by IntelHQ from 2 signals across 2 sources.',
  research: { known: '', sources: 'Public Works | https://city.example/notice\nRoad agency | https://roads.example/advisory' }
};
const editions = (keys) => Object.fromEntries(keys.map(key => [key, { content: 'Saved ' + key, status: 'draft' }]));
const legacy = { id: 'legacy', format: 'weekly', storyIds: ['road'], channels: editions(['website','email','x','instagram']) };
const single = { id: 'single', packageKind: 'single-story-v1', format: 'incident', storyIds: ['road'],
  channels: { ...editions(['website','facebook','instagram']), instagram: { content: 'Saved caption', visualSuggestion: 'Saved visual', status: 'held' } } };

function setup(initial = {}) {
  let saved = JSON.stringify({ stories: [], tasks: [], ...initial });
  const shown = new Map();
  const ui = (id) => {
    if (!shown.has(id)) shown.set(id, { value: '', checked: false, textContent: '', innerHTML: '', classList: { toggle() {} } });
    return shown.get(id);
  };
  for (const id of ['nr-review-queue','nr-review-feedback','nr-copy-state','nr-digest-title','nr-digest-format',
    'nr-digest-scope','nr-digest-story','nr-digest-opening','nr-digest-output','nr-digest-approval','nr-digest-readiness',
    'nr-digest-story-wrap','nr-digest-scope-wrap','nr-single-story-edit-note','nr-review-wins','nr-review-risks','nr-review-next']) ui(id);
  const confirm = { allow: true, count: 0 };
  const context = {
    document: { readyState: 'loading', addEventListener() {}, querySelectorAll() { return []; },
      getElementById(id) { return shown.get(id) || null; } },
    localStorage: { getItem(k) { assert.equal(k, key); return saved; }, setItem(k, v) { assert.equal(k, key); saved = v; } },
    URL, console, confirm() { confirm.count++; return confirm.allow; }
  };
  context.window = context;
  runInNewContext(js, context, { filename: 'newsroom.js' });
  return { app: context, ui, confirm, data: () => JSON.parse(saved), story(id) { return context.inspect.snapshot().stories.find(s => s.id === id); } };
}

test('opening existing saved data preserves roundup and single-story editions; JSON import uses the same migration', () => {
  const fixture = { stories: [notice], tasks: [], briefings: [legacy, single], selectedBriefingId: 'single' };
  const f = setup(fixture);
  for (const state of [f.app.inspect.snapshot(), f.app.inspect.normalizeState(JSON.parse(JSON.stringify(fixture)))]) {
    assert.deepEqual(Object.keys(state.briefings[0].channels), ['website','email','x','instagram']);
    assert.deepEqual(Object.keys(state.briefings[1].channels), ['website','facebook','instagram']);
    assert.equal(state.briefings[1].channels.instagram.visualSuggestion, 'Saved visual');
    assert.equal(state.briefings[1].channels.instagram.status, 'held');
    assert.equal(state.selectedBriefingId, 'single');
  }
});

if (process.env.INTELHQ_COMPAT_ONLY !== '1') {
  test('the website desk opens first, with every older tool under More', () => {
    assert.match(html, /class="nr-view active" id="nr-view-site-approve"/);
    const [front, more] = html.split('<summary>More</summary>');
    for (const view of ['site-approve', 'site-write', 'site-live', 'site-breaking']) assert.ok(front.includes(`class="nr-tab${view === 'site-approve' ? ' active' : ''}" data-nr-view="${view}"`), view);
    for (const view of ['write', 'reviews', 'distribution', 'digest', 'discovery', 'queue']) assert.ok(more.includes(`data-nr-view="${view}" type="button"`), view);
  });

  test('Ready action and legacy stage selector reject the same incomplete stories', () => {
    const f = setup({ stories: [
      { ...notice, id: 'thin', notes: '', research: { analysis: 'Speculation alone is not reporting.' } },
      { ...notice, id: 'unsigned', confidence: 'reported' },
      { ...notice, id: 'unsourced', source: '' }
    ] });
    for (const id of ['thin','unsigned','unsourced']) {
      f.app.markNewsroomReady(id);
      f.app.updateNewsroomStoryStatus(id, 'ready');
      assert.equal(f.story(id).status, 'review');
      assert.match(f.ui('nr-review-feedback').textContent, /Not marked Ready/);
    }
  });

  test('Discovery metadata does not count as facts; real facts still require deliberate confirmation', () => {
    const f = setup({ stories: [discovery] });
    f.app.confirmNewsroomDiscovery(discovery.id);
    assert.equal(f.confirm.count, 0);
    f.app.markNewsroomReady(discovery.id);
    assert.match(f.ui('nr-review-feedback').textContent, /Add confirmed facts/);
    f.story(discovery.id).research.known = 'The city reports that one lane is closed.';
    f.app.markNewsroomReady(discovery.id);
    assert.match(f.ui('nr-review-feedback').textContent, /Confirm the Discovery sources/);
    f.confirm.allow = false;
    f.app.confirmNewsroomDiscovery(discovery.id);
    assert.equal(f.story(discovery.id).discoveryConfirmation, undefined);
    f.confirm.allow = true;
    f.app.confirmNewsroomDiscovery(discovery.id);
    f.app.markNewsroomReady(discovery.id);
    assert.equal(f.story(discovery.id).status, 'ready');
    assert.ok(f.data().stories[0].discoveryConfirmation);
  });

  test('legacy Ready Discovery stories need recheck and cannot create a draft from the digest', () => {
    const f = setup({ stories: [{ ...discovery, status: 'ready', research: { ...discovery.research, known: 'A city lane is closed.' } }] });
    f.app.setNewsroomView('reviews');
    assert.match(f.ui('nr-review-queue').innerHTML, /Needs recheck/);
    f.app.sendStoryToDigest(discovery.id);
    assert.match(f.ui('nr-digest-readiness').textContent, /Confirm the Discovery sources/);
    f.ui('nr-digest-approval').checked = true;
    f.app.approveNewsroomDigest();
    assert.match(f.ui('nr-copy-state').textContent, /Approval blocked/);
    assert.equal(f.data().briefings.length, 0);
  });

  test('changed Discovery evidence requires reconfirmation; unchanged data survives reload', () => {
    const f = setup({ stories: [{ ...discovery, research: { ...discovery.research, known: 'A city lane is closed.' } }] });
    f.app.confirmNewsroomDiscovery(discovery.id);
    const g = setup(f.data());
    g.app.markNewsroomReady(discovery.id);
    assert.equal(g.story(discovery.id).status, 'ready');
    g.story(discovery.id).research.known = 'The whole road is closed.';
    g.app.sendStoryToDigest(discovery.id);
    assert.match(g.ui('nr-digest-readiness').textContent, /Confirm the Discovery sources/);
  });

  test('manual story keeps the one-story preview, fresh revision and human approval gates', () => {
    const f = setup({ stories: [notice] });
    f.app.markNewsroomReady(notice.id);
    f.app.sendStoryToDigest(notice.id);
    f.app.approveNewsroomDigest();
    assert.match(f.ui('nr-copy-state').textContent, /human approval confirmation/);
    f.ui('nr-digest-approval').checked = true;
    f.story(notice.id).updatedAt = '2026-12-05T00:00:00Z';
    f.app.approveNewsroomDigest();
    assert.match(f.ui('nr-copy-state').textContent, /Generate and review/);
    f.app.sendStoryToDigest(notice.id);
    f.ui('nr-digest-approval').checked = true;
    f.app.approveNewsroomDigest();
    const [pkg] = f.data().briefings;
    assert.deepEqual(Object.keys(pkg.channels), ['website','facebook','instagram']);
    assert.ok(Object.values(pkg.channels).every(c => c.status === 'draft'));
  });

  test('Quick Capture sends an incomplete Ready selection to Review with a reason', () => {
    const f = setup();
    const fields = { title: 'Closure report with no facts', topic: 'Orange County', priority: 'routine',
      confidence: 'verified', status: 'ready', source: 'https://city.example/notice', notes: '' };
    for (const [field, value] of Object.entries(fields)) f.ui('nr-story-' + field).value = value;
    f.ui('nr-capture-feedback');
    f.app.inspect.captureStory({ preventDefault() {}, target: { reset() {} } });
    assert.equal(f.data().stories[0].status, 'review');
    assert.match(f.ui('nr-capture-feedback').textContent, /Add a source summary or confirmed facts/);
  });

  test('Back to Research removes a story from Needs Review without deleting it', () => {
    const f = setup({ stories: [notice] });
    assert.equal(f.app.inspect.reviewQueueStories().length, 1);
    f.app.updateNewsroomStoryStatus(notice.id, 'researching');
    assert.equal(f.app.inspect.reviewQueueStories().length, 0);
    assert.equal(f.data().stories[0].status, 'researching');
  });

  test('same source URL is counted and cited once, with its recorded attribution', () => {
    const f = setup();
    const story = { ...notice, source: 'https://city.example/notice#top',
      research: { ...notice.research,
        sources: 'City Public Works | https://city.example/notice\nRoad agency | https://roads.example/alert\nCity Public Works | https://city.example/notice?rev=2' } };
    const sources = f.app.inspect.sourceLinesForStory(story);
    assert.equal(sources.length, 3);
    assert.equal(sources[0], 'City Public Works | https://city.example/notice');
    const article = f.app.inspect.buildPublishReadyArticle(story.title, 'incident', '', [story]);
    assert.equal((article.markdown.match(/\]\(https:\/\/city\.example\/notice\)/g) || []).length, 1);
    assert.match(article.markdown, /\[City Public Works\]/);
    assert.match(article.markdown, /\?rev=2/);
  });

  test('the mobile compact mode is newsroom-only and Backup and Restore remain available', () => {
    assert.match(html, /@media \(max-width: 640px\) \{\s+body:has\(#panel-newsroom\.active\) #global-ticker/);
    assert.match(html, /<summary>More<\/summary>[\s\S]*?exportNewsroomData\(\)[\s\S]*?id="nr-import-file"/);
    assert.match(html, /nr-capture-shortcut/);
  });

  test('new weekly roundups still use original channels', () => {
    const f = setup({ stories: [{ ...notice, status: 'ready' }, { ...notice, id:'road-2', status:'ready' }] });
    f.ui('nr-digest-format').value = 'weekly';
    f.ui('nr-digest-scope').value = 'ready';
    f.app.generateNewsroomDigest();
    f.ui('nr-digest-approval').checked = true;
    f.app.approveNewsroomDigest();
    assert.deepEqual(Object.keys(f.data().briefings[0].channels), ['website','email','x','instagram']);
  });
}
