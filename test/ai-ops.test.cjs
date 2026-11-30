const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
function setup(response) {
  const nodes = new Map();
  const document = {getElementById(id) { if(!nodes.has(id)) nodes.set(id,{textContent:'',replaceChildren(){},appendChild(){}}); return nodes.get(id); }, createElement(){return {};}};
  const storage = new Map(); const calls = []; const marks = [];
  const ctx = vm.createContext({document,Date,AbortSignal,localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},fetch:async (...args)=>{calls.push(args);return response;},markHealth:(...args)=>marks.push(args)});
  vm.runInContext(fs.readFileSync('ai-ops.js','utf8'),ctx);
  const src=fs.readFileSync('hq.js','utf8');
  vm.runInContext(src.slice(src.indexOf('let aiDigestPending'),src.indexOf('/* ── NEWS COLUMNS')),ctx);
  return {ctx,storage,calls,marks,nodes};
}
test('legacy timestamp is never promoted to generation time',()=>{
 const {ctx}=setup(); assert.equal(ctx.AIOps.digestMeta({ts:'2026-11-30T00:00:00Z'}).generatedAt,null);
 assert.match(ctx.AIOps.digestLabel({ts:'2026-11-30T00:00:00Z'}),/Generation time unknown/);
});
test('digest fetch works without headlines and preserves Worker time',async()=>{
 const t=setup({ok:true,json:async()=>({digest:'Saved digest',timestamp:'2026-11-29T08:00:00Z'})});
 await t.ctx.fetchAIDigest(); const saved=JSON.parse(t.storage.get('hq-ai-digest'));
 assert.equal(saved.generatedAt,'2026-11-29T08:00:00.000Z'); assert.ok(saved.checkedAt); assert.equal(t.calls.length,1); assert.equal(t.marks[0][1],true);
});
test('HTTP failure marks health false and retains legacy digest without invented generation time',async()=>{
 const t=setup({ok:false,status:503});t.storage.set('hq-ai-digest',JSON.stringify({digest:'Older copy',ts:'2026-11-29T00:00:00Z'}));
 await t.ctx.fetchAIDigest(); assert.equal(t.marks[0][1],false);assert.equal(t.nodes.get('ai-digest-text').textContent,'Older copy');
 assert.match(t.nodes.get('digest-timestamp').textContent,/Generation time unknown/);
});
test('GI health state precedence and allowlisted context',async()=>{
 const t=setup({ok:true,json:async()=>({snapshotBuiltAt:'2026-11-30T01:00:00Z',held:'secret',feeds:[{id:'usgs',ok:true,lastError:'credential',terms:'secret',off:true},{id:'nws',limited:true,stale:true},{id:'rss',stale:true},{id:'fire',ok:true},{id:'other',ok:false}]})});
 await t.ctx.AIOps.open();t.ctx.AIOps.setDigest({digest:'private text',income:'secret',generatedAt:'2026-11-30T00:00:00Z'});
 const c=JSON.parse(JSON.stringify(t.ctx.AIOps.context()));
 assert.deepEqual(c.gi.feeds.map(f=>f.state),['off','limited','stale','ok','failing']);
 assert.equal(c.gi.snapshotRef.id,'socal');assert.equal(c.agents.claude,'not-connected');
 assert.ok(!JSON.stringify(c).includes('secret'));assert.ok(!JSON.stringify(c).includes('private text'));
 assert.deepEqual(t.calls.map(c=>c[0]),['/gi/v1/health']);
});
test('failed GI read is explicit in context',async()=>{
 const t=setup({ok:false,status:500});await t.ctx.AIOps.open();assert.equal(t.ctx.AIOps.context().gi.readStatus,'failed');assert.equal(t.marks[0][1],false);
});
test('F1: persisted success/failure controls digest context, not fresh check time',async()=>{
 const t=setup({ok:false,status:503});
 assert.equal(t.ctx.AIOps.digestMeta({checkedAt:new Date().toISOString()}).readStatus,'not-checked');
 assert.equal(t.ctx.AIOps.digestMeta({checkOk:true}).readStatus,'ok');
 t.storage.set('hq-ai-digest',JSON.stringify({digest:'Saved',checkOk:true}));
 await t.ctx.fetchAIDigest();assert.equal(JSON.parse(t.storage.get('hq-ai-digest')).checkOk,false);
 assert.equal(t.ctx.AIOps.context().digest.readStatus,'failed');
 assert.match(t.nodes.get('aiops-digest').textContent,/Read status failed/);
});
test('F3: labels stay out of context',async()=>{
 const t=setup({ok:true,json:async()=>({feeds:[{id:'usgs',label:'US Geological Survey',ok:true}]})});
 await t.ctx.AIOps.open();assert.equal(t.ctx.AIOps.context().gi.feeds[0].id,'usgs');
 assert.equal(t.ctx.AIOps.context().gi.feeds[0].label,undefined);
});
