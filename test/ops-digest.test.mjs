import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const worker=(await import('data:text/javascript;base64,'+Buffer.from(fs.readFileSync('hq-worker.js','utf8')).toString('base64'))).default;
const req=(host='hq.ocscanner.media',method='GET')=>new Request('https://'+host+'/ops/digest',{method});
test('stored-only digest read and no data never write or fetch',async()=>{
 for(const record of [null,{text:'Saved',timestamp:1795996800000}]) {
  let reads=0;const env={DIGEST_KV:{get:async(key,type)=>{assert.equal(key,'digest');assert.equal(type,'json');reads++;return record;}}};
  const r=await worker.fetch(req(),env);assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');
  assert.equal((await r.json()).status,record?'ok':'no-data');assert.equal(reads,1);
 }
});
test('non-HQ hosts and non-GET cannot read KV',async()=>{
 const env={DIGEST_KV:{get(){throw Error('must not read');}}};
 assert.equal((await worker.fetch(req('preview.workers.dev'),env)).status,403);
 assert.equal((await worker.fetch(req('localhost'),env)).status,403);
 assert.equal((await worker.fetch(req(undefined,'POST'),env)).status,405);
});
test('missing, broken and corrupt storage fail closed',async()=>{
 assert.equal((await worker.fetch(req(),{})).status,503);
 assert.equal((await worker.fetch(req(),{DIGEST_KV:{get:async()=>{throw Error('private');}}})).status,503);
 assert.equal((await worker.fetch(req(),{DIGEST_KV:{get:async()=>({text:3})}})).status,502);
});
test('service worker bypasses ops even with cached data',async()=>{
 const {default:vm}=await import('node:vm');const listeners={};
 vm.runInNewContext(fs.readFileSync('sw.js','utf8'),{self:{location:{origin:'https://hq.ocscanner.media'},addEventListener:(n,f)=>listeners[n]=f},URL});
 let intercepted=false;listeners.fetch({request:new Request('https://hq.ocscanner.media/ops/digest'),respondWith(){intercepted=true;}});
 assert.equal(intercepted,false);
});
