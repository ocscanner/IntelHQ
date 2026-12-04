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
  'globalThis.inspect = { normalizeState, reviewQueueStories, captureStory, sourceLinesForStory, buildPublishReadyArticle, parseImportedBrief, previewImportedBrief, saveImportedBrief, openImportedBriefDuplicate, snapshot: () => state };})();');
const key = 'intelHQ-newsroom-v1';

const notice = {
  id: 'road', title: 'Overnight closure on Oak Street', topic: 'Orange County',
  priority: 'routine', status: 'review', confidence: 'verified', source: 'https://city.example/notice',
  notes: 'Public Works says the westbound lane will close overnight for resurfacing.',
  research: { known: 'One westbound lane will close overnight.' }, createdAt: '2026-12-04T00:00:00Z', updatedAt: '2026-12-04T01:00:00Z'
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
  let failWrite = false;
  const shown = new Map();
  const ui = (id) => {
    if (!shown.has(id)) shown.set(id, { value: '', checked: false, textContent: '', innerHTML: '', classList: { toggle() {} } });
    return shown.get(id);
  };
  for (const id of ['nr-review-queue','nr-review-feedback','nr-copy-state','nr-digest-title','nr-digest-format',
    'nr-digest-scope','nr-digest-story','nr-digest-opening','nr-digest-output','nr-digest-approval','nr-digest-readiness',
    'nr-digest-story-wrap','nr-digest-scope-wrap','nr-single-story-edit-note','nr-review-wins','nr-review-risks','nr-review-next',
    'nr-import-text','nr-import-preview','nr-import-save','nr-import-existing','nr-import-status']) ui(id);
  const confirm = { allow: true, count: 0 };
  const context = {
    document: { readyState: 'loading', addEventListener() {}, querySelectorAll() { return []; },
      getElementById(id) { return shown.get(id) || null; } },
    localStorage: { getItem(k) { assert.equal(k, key); return saved; }, setItem(k, v) { assert.equal(k, key); if (failWrite) throw new Error('Simulated full storage'); saved = v; } },
    URL, console, confirm() { confirm.count++; return confirm.allow; }
  };
  context.window = context;
  runInNewContext(js, context, { filename: 'newsroom.js' });
  return { app: context, ui, confirm, data: () => JSON.parse(saved), failWrite: () => { failWrite = true; },
    simulateOutsideSave: (data) => { saved = JSON.stringify(data); }, story(id) { return context.inspect.snapshot().stories.find(s => s.id === id); } };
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
  test('Needs Review opens first; existing views remain under More or Drafts', () => {
    assert.match(html, /data-nr-view="reviews" type="button">Needs Review/);
    assert.match(html, /class="nr-view active" id="nr-view-reviews"/);
    assert.match(html, /<summary>More<\/summary>[\s\S]*?data-nr-view="digest"/);
    assert.match(html, /data-nr-view="distribution" type="button">Drafts/);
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

const importFixture = {
  schema: 'ocscanner-story-brief-v1',
  headline: 'Westbound lane closure on Oak Street',
  desk: 'Orange County',
  summary: 'Example city officials announced an overnight closure for roadwork.',
  facts: ['One westbound lane will close between First Street and Second Street.'],
  open_questions: ['The date could change if it rains.'],
  sources: [{ name: 'Example City Public Works', url: 'https://city.example/notices/100' }],
  notice_id: 'CITY-100',
  area: 'Oak Street',
  effective_window: '6 p.m.–11 p.m. Pacific on Dec. 4',
  checked_at: '2026-12-04T03:30:00-08:00'
};
function previewBrief(f, data = importFixture) {
  f.ui('nr-import-text').value = typeof data === 'string' ? data : JSON.stringify(data);
  f.app.inspect.previewImportedBrief({ preventDefault() {} });
}
test('import preview displays the brief without writing or altering existing records', () => {
  const f = setup({ stories: [notice], briefings: [legacy, single] });
  const before = f.data();
  previewBrief(f, '\x60\x60\x60json\n' + JSON.stringify(importFixture) + '\n\x60\x60\x60');
  assert.deepEqual(f.data(), before);
  assert.match(f.ui('nr-import-preview').innerHTML, /Effective window/);
  assert.match(f.ui('nr-import-preview').innerHTML, /href="https:\/\/city\.example\/notices\/100"/);
  assert.equal(f.ui('nr-import-save').hidden, false);
});

test('import saves one Reported story to Review without disturbing old stories or drafts', () => {
  const f = setup({ stories: [notice], briefings: [legacy, single] });
  const before = f.data();
  previewBrief(f);
  f.app.inspect.saveImportedBrief();
  f.app.inspect.saveImportedBrief();
  const after = f.data();
  assert.equal(after.stories.length, 2);
  assert.equal(after.stories[0].status, 'review');
  assert.equal(after.stories[0].confidence, 'reported');
  assert.deepEqual(after.stories[1], notice);
  assert.deepEqual(after.briefings[0].channels.website.content, before.briefings[0].channels.website.content);
  assert.equal(after.briefings[1].channels.instagram.visualSuggestion, 'Saved visual');
  assert.equal(setup(after).story(after.stories[0].id).importedBrief.noticeId, 'CITY-100');
});

test('unsafe fields, bad sources, unsupported schema, and oversized or malformed pastes do not save', () => {
  const cases = [
    {...importFixture, status: 'ready'}, {...importFixture, confidence: 'verified'}, {...importFixture, role: 'owner'},
    {...importFixture, schema: 'unknown'}, {...importFixture, facts: []},
    {...importFixture, sources: [{ name: 'Bad', url: 'javascript:void(0)' }]},
    {...importFixture, sources: [{ name: 'Bad', url: 'https://name:pass@city.example/' }]},
    {...importFixture, checked_at: '12/4 at 9pm'}, 'not json', ' '.repeat(16001)
  ];
  for(const data of cases) {
    const f = setup();
    previewBrief(f, data);
    assert.equal(f.ui('nr-import-preview').hidden, true);
    assert.equal(f.ui('nr-import-save').hidden, true);
    f.app.inspect.saveImportedBrief();
    assert.equal(f.data().stories.length, 0);
  }
});

test('duplicate URL or same issuer and notice ID finds existing story rather than appending', () => {
  const f = setup();
  previewBrief(f);
  f.app.inspect.saveImportedBrief();
  for (const url of ['https://city.example/notices/100#top', 'https://city.example/another-location']) {
    previewBrief(f, {...importFixture, sources: [{name:'City', url}]});
    assert.match(f.ui('nr-import-status').textContent, /already exists/);
    assert.equal(f.ui('nr-import-existing').hidden, false);
    assert.equal(f.ui('nr-import-save').hidden, true);
    f.app.inspect.saveImportedBrief();
    assert.equal(f.data().stories.length, 1);
  }
});

test('a changed paste, outside workspace update, or full storage cannot commit an import', () => {
  const f = setup();
  previewBrief(f);
  f.ui('nr-import-text').value += ' ';
  f.app.inspect.saveImportedBrief();
  assert.equal(f.data().stories.length, 0);
  previewBrief(f);
  f.simulateOutsideSave({ stories: [notice], tasks: [] });
  f.app.inspect.saveImportedBrief();
  assert.equal(f.data().stories.length, 1);
  previewBrief(f);
  assert.match(f.ui('nr-import-status').textContent, /reload/);
  const g = setup();
  previewBrief(g);
  g.failWrite();
  g.app.inspect.saveImportedBrief();
  assert.equal(g.data().stories.length, 0);
  assert.equal(g.app.inspect.snapshot().stories.length, 0);
  assert.match(g.ui('nr-import-status').textContent, /Could not save/);
});

test('imported content is shown as text and does not self-verify; approved brief still generates three drafts', () => {
  const f = setup();
  previewBrief(f, {...importFixture, headline: 'Example <em>headline</em>'});
  assert.match(f.ui('nr-import-preview').innerHTML, /&lt;em&gt;headline&lt;\/em&gt;/);
  f.app.inspect.saveImportedBrief();
  const id = f.data().stories[0].id;
  f.app.markNewsroomReady(id);
  assert.equal(f.story(id).status, 'review');
  f.story(id).confidence = 'verified';
  f.app.markNewsroomReady(id);
  f.app.sendStoryToDigest(id);
  f.ui('nr-digest-approval').checked = true;
  f.app.approveNewsroomDigest();
  assert.deepEqual(Object.keys(f.data().briefings[0].channels), ['website','facebook','instagram']);
});
