'use strict';

// Run: node --test tests/newsroom-story-desk.browser.cjs
// Requires Playwright with Chromium, or CHROMIUM_EXECUTABLE to point to a local installation.
const {test,before,after} = require('node:test');
const assert = require('node:assert/strict');
const {createServer} = require('node:http');
const {readFile} = require('node:fs/promises');
const {join} = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = join(__dirname,'..');
const files = {'/hq.html':'text/html','/newsroom.js':'text/javascript',
  '/newsroom.css':'text/css','/hq.css':'text/css','/briefing.css':'text/css'};
const store = 'intelHQ-newsroom-v1';
let server, browser, origin;

before(async()=>{
  server=createServer(async(req,res)=>{
    const path=new URL(req.url,'http://localhost').pathname;
    if(!Object.hasOwn(files,path)){res.writeHead(404).end();return;}
    try{const body=await readFile(join(base,path.slice(1)));res.writeHead(200,{'Content-Type':files[path]});res.end(body);}
    catch{res.writeHead(404).end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  origin='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE || undefined,args:['--no-sandbox']});
});
after(async()=>{await browser?.close();if(server)await new Promise(resolve=>server.close(resolve));});

async function fixture(seed=null) {
  const ctx=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'});
  const writes=[], errors=[];
  await ctx.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(route.request().method()!=='GET') writes.push(url.href);
    if(url.origin!==origin || !Object.hasOwn(files,url.pathname)) {await route.abort();return;}
    await route.continue();
  });
  // The full template includes an unrelated inline Elections bootstrap. Disable its external data.
  await ctx.addInitScript(()=>{window.ElectionBoard={mount:()=>({refresh(){}})};});
  const page=await ctx.newPage();
  page.on('pageerror',error=>errors.push(error.message));
  if(seed) await page.addInitScript(({seed,store})=>{if(!localStorage.getItem(store))localStorage.setItem(store,JSON.stringify(seed));},{seed,store});
  return {page,ctx,errors,writes,open:async()=>{
    await page.goto(origin+'/hq.html');
    await page.evaluate(()=>document.getElementById('panel-newsroom').classList.add('active'));
  }};
}
const state=page=>page.evaluate(store=>JSON.parse(localStorage.getItem(store)),store);
const title=page=>page.locator('#nr-desk-title');
const body=page=>page.locator('#nr-desk-body');
const feedback=page=>page.locator('#nr-desk-feedback').innerText();
// The HQ-only tools sit under More.
const desk=async(page,view)=>{await page.locator('.nr-more').evaluate(el=>{el.open=true;});await page.locator('.nr-editor-nav [data-nr-view="'+view+'"]').click();};
const button=(page,name)=>page.locator('#nr-desk-form').getByRole('button',{name,exact:true});

test('mobile: headline and story are enough to save a draft and reopen it after reload',async()=>{
  const f=await fixture();
  try{
    await f.open();
    await desk(f.page,'write');
    assert.equal(await f.page.locator('#nr-desk-details').getAttribute('open'),null);
    assert.equal(await f.page.locator('#nr-view-write').evaluate(el=>el.scrollWidth<=el.clientWidth),true);
    await title(f.page).fill('A local story');
    await body(f.page).fill('A first draft, without a separate source form.');
    await button(f.page,'Save Draft').click();
    assert.equal((await state(f.page)).stories[0].status,'drafting');
    assert.equal((await state(f.page)).briefings.length,0);
    assert.match(await feedback(f.page),/^Saved/);
    await f.open();
    await desk(f.page,'write');
    await f.page.getByRole('button',{name:'Open A local story'}).click();
    assert.equal(await body(f.page).inputValue(),'A first draft, without a separate source form.');
    assert.deepEqual(f.errors,[]);assert.deepEqual(f.writes,[]);
  }finally{await f.ctx.close();}
});

test('mobile: pasted submissions are unverified until approved; three editable drafts preserve exact article',async()=>{
  const f=await fixture();
  const story='A dense fog advisory was issued for coastal areas.\n\nDrivers should check conditions before leaving.';
  try{
    await f.open();
    await desk(f.page,'write');
    await title(f.page).fill('Coastal fog advisory');
    await body(f.page).fill(story);
    await f.page.locator('#nr-desk-origin').selectOption('ai');
    await button(f.page,'Save Draft').click();
    assert.equal((await state(f.page)).stories[0].confidence,'reported');
    assert.equal((await state(f.page)).stories[0].status,'review');
    assert.match(await f.page.locator('#nr-review-queue').innerText(),/AI draft/);
    await f.page.getByRole('button',{name:'Review Coastal fog advisory'}).click();
    const approve=button(f.page,'Approve & Create Drafts');
    await approve.click();
    assert.match(await feedback(f.page),/confirm you checked/);
    await f.page.locator('#nr-desk-confirm').check();
    await approve.click();
    assert.match(await feedback(f.page),/Add a source/);
    assert.equal((await state(f.page)).briefings.length,0);
    const article=story+'\n\nSource: https://weather.example.test/advisory';
    await body(f.page).fill(article);
    assert.equal(await f.page.locator('#nr-desk-confirm').isChecked(),false);
    await f.page.locator('#nr-desk-confirm').check();
    await approve.click();
    const saved=await state(f.page);
    assert.equal(saved.briefings.length,1);
    assert.equal(saved.briefings[0].body,article);
    assert.ok(saved.briefings[0].channels.website.content.endsWith(article));
    assert.deepEqual(Object.keys(saved.briefings[0].channels),['website','facebook','instagram']);
    assert.ok(Object.values(saved.briefings[0].channels).every(channel=>channel.status==='draft'));
    assert.ok(saved.briefings[0].channels.instagram.visualSuggestion);
    assert.equal(await f.page.locator('#nr-view-distribution').isVisible(),true);
    await desk(f.page,'write');
    await f.page.getByRole('button',{name:'Open Coastal fog advisory'}).click();
    await f.page.locator('#nr-desk-confirm').check();
    await approve.click();
    assert.equal((await state(f.page)).briefings.length,1);
    assert.deepEqual(f.errors,[]);assert.deepEqual(f.writes,[]);
  }finally{await f.ctx.close();}
});

test('contributor labels show up in review and another tab cannot overwrite current storage',async()=>{
  const f=await fixture();
  try{
    await f.open();
    await desk(f.page,'write');
    await title(f.page).fill('Contributed draft');
    await body(f.page).fill('The draft awaiting an editor.');
    await f.page.locator('#nr-desk-origin').selectOption('contributor');
    await button(f.page,'Send to Review').click();
    assert.match(await f.page.locator('#nr-review-queue').innerText(),/Contributor draft/);
    await f.page.getByRole('button',{name:'Review Contributed draft'}).click();
    const second=await f.ctx.newPage();
    await second.goto(origin+'/hq.html');
    await second.evaluate(store=>{
      const current=JSON.parse(localStorage.getItem(store));
      current.stories[0].title='Updated in another tab';localStorage.setItem(store,JSON.stringify(current));
    },store);
    await button(f.page,'Save Draft').click();
    assert.match(await feedback(f.page),/This story changed/);
    assert.equal((await state(f.page)).stories[0].title,'Updated in another tab');
    assert.deepEqual(f.errors,[]);assert.deepEqual(f.writes,[]);
  }finally{await f.ctx.close();}
});

test('existing Discovery review and approved roundup records remain intact',async()=>{
  const f=await fixture({stories:[{id:'legacy-review',title:'Older review item',status:'review',
    source:'https://agency.example.test/legacy',notes:'Existing text.',research:{}},
    {id:'discovery-review',title:'Discovery item',status:'review',discoveryIds:['one'],research:{}}],
    tasks:[],briefings:[{id:'roundup',title:'Older roundup',format:'daily',channels:{website:{content:'Old article'},
      email:{content:'Old newsletter'},x:{content:'Old thread'},instagram:{content:'Old caption'}}}]});
  try{
    await f.open();
    await desk(f.page,'reviews');
    assert.match(await f.page.locator('#nr-review-queue').innerText(),/Discovery item/);
    await f.page.getByRole('button',{name:'Review Older review item'}).click();
    assert.equal(await body(f.page).inputValue(),'Existing text.');
    await desk(f.page,'distribution');
    assert.match(await f.page.locator('#nr-channel-tabs').innerText(),/The Signal/);
    assert.match(await f.page.locator('#nr-channel-tabs').innerText(),/X \/ Thread/);
    assert.deepEqual(f.errors,[]);assert.deepEqual(f.writes,[]);
  }finally{await f.ctx.close();}
});

test('legacy working notes stay private and the original saved notes are not rewritten',async()=>{
  const f=await fixture({stories:[{id:'legacy-private',title:'Older draft',status:'ready',
    source:'https://agency.example.test/bulletin', notes:'Public draft paragraph.',
    research:{known:'Reported public fact.',thesis:'INTERNAL THESIS',analysis:'INTERNAL ANALYSIS'}}],
    tasks:[],briefings:[]});
  try{
    await f.open();
    await desk(f.page,'reviews');
    await f.page.getByRole('button',{name:'Review Older draft'}).click();
    assert.equal(await body(f.page).inputValue(),'Public draft paragraph.\n\nReported public fact.');
    assert.equal(await f.page.locator('#nr-desk-working-notes').getAttribute('open'),null);
    assert.match(await f.page.locator('#nr-desk-working-text').textContent(),/INTERNAL THESIS[\s\S]+INTERNAL ANALYSIS/);
    await title(f.page).fill('Older draft, new headline');
    await f.page.locator('#nr-desk-confirm').check();
    await button(f.page,'Approve & Create Drafts').click();
    const saved=await state(f.page);
    assert.equal(saved.stories[0].notes,'Public draft paragraph.');
    assert.equal(saved.stories[0].research.analysis,'INTERNAL ANALYSIS');
    assert.equal(saved.stories[0].research.thesis,'INTERNAL THESIS');
    assert.equal(saved.briefings.length,1);
    assert.doesNotMatch(JSON.stringify(saved.briefings[0]),/INTERNAL/);
    assert.ok(saved.briefings[0].channels.website.content.endsWith('Public draft paragraph.\n\nReported public fact.'));
    assert.deepEqual(f.errors,[]);assert.deepEqual(f.writes,[]);
  }finally{await f.ctx.close();}
});

test('a corrected story keeps its earlier package as an older read-only draft',async()=>{
  const f=await fixture();
  try{
    await f.open();
    await desk(f.page,'write');
    await title(f.page).fill('Original title');
    const url='https://agency.example.test/region_(west)';
    const original='Original draft based on the [advisory]('+url+').';
    await body(f.page).fill(original);
    await f.page.locator('#nr-desk-details summary').click();
    assert.equal(await f.page.locator('#nr-desk-found a').getAttribute('href'),url);
    await button(f.page,'Send to Review').click();
    await f.page.getByRole('button',{name:'Review Original title'}).click();
    await f.page.locator('#nr-desk-confirm').check();
    await button(f.page,'Approve & Create Drafts').click();
    await desk(f.page,'write');
    await f.page.getByRole('button',{name:'Open Original title'}).click();
    await title(f.page).fill('Corrected title');
    await body(f.page).fill('Corrected paragraph.\n\n'+url);
    await f.page.locator('#nr-desk-confirm').check();
    await button(f.page,'Approve & Create Drafts').click();
    const saved=await state(f.page);
    assert.equal(saved.briefings.length,2);
    assert.equal(saved.briefings[1].supersededBy,saved.briefings[0].id);
    assert.equal(saved.briefings[1].body,original);
    assert.match(saved.briefings[0].channels.website.content,/Corrected paragraph/);
    await f.page.locator('#nr-package-list').getByRole('button',{name:/Original title.*Older version/}).click();
    assert.equal(await f.page.locator('#nr-package-status').textContent(),'Older version');
    assert.equal(await f.page.locator('#nr-channel-output').getAttribute('readonly'),'');
    assert.equal(await f.page.getByRole('button',{name:'Record published',exact:true}).isDisabled(),true);
    await f.page.evaluate(()=>window.saveDistributionDraft());
    assert.equal((await state(f.page)).briefings[1].channels.website.content,saved.briefings[1].channels.website.content);
    assert.deepEqual(f.errors,[]);assert.deepEqual(f.writes,[]);
  }finally{await f.ctx.close();}
});
