import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,unlinkSync,existsSync,readFileSync,writeFileSync,symlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {makeApp} from '../app.mjs';
import {OriginalExports,ORIGINAL_Finto_URL,gregorian} from '../original-exports.mjs';

const at=Date.parse('2026-12-12T14:30:00Z');
const wide={from:'1405/09/20',to:'1405/09/21'};
const day={from:'1405/09/21',to:'1405/09/21'};
const query=(action,range)=>({id:'tap',from:{id:8},message:{chat:{type:'private',id:8}},
 data:'v4:'+action+':'+range.from.replaceAll('/','-')+':'+range.to.replaceAll('/','-')});
const bytes=Buffer.alloc(64,7);
bytes.write('504b0304',0,'hex');

function fixture(t,{archive,originals}={}){
 const folder=mkdtempSync(join(tmpdir(),'finto-original-flow-'));
 const db=new OriginalExports(folder,{now:()=>at});
 t.after(()=>{db.close();rmSync(folder,{recursive:true,force:true});});
 const events=[];
 let fintoReads=0,legacyCalls=0;
 t.after(()=>{assert.equal(fintoReads,0);assert.equal(legacyCalls,0);});
 const bale={send:async(owner,text)=>events.push({owner,text}),answer:async(_,text)=>events.push({toast:text}),
  archive:archive??(async(owner,doc,range,source)=>{events.push({owner,doc,range,source});return {message_id:7};})};
 const app=makeApp({owner:'8',bale,now:()=>at,
  originals:originals??db,
  finto:new Proxy({}, {get(){fintoReads++;throw new Error('Must not fetch raw data in the app');}}),
  archive:()=>{legacyCalls++;throw new Error('Must not regenerate official files');}
 });
 const seed=range=>{
  assert.equal(db.request(10,range),'queued');
  assert.equal(db.claim().id,'10');
  const [p]=db.roster(10,[{id:'sample',first_name:'آزمایشی',last_name:'نمونه',is_active:true}]);
  const tmp=i=>'/opt/codex/downloads/01234567-1111-2222-3333-0123456789ab/'+i+'1234567-1111-2222-3333-0123456789ab';
  const proof={source:ORIGINAL_Finto_URL,range,checkedAt:at,entries:[
   {personId:p.id,visiblePerson:p.name,reportUrl:ORIGINAL_Finto_URL+"?from="+gregorian(range.from)+"&to="+gregorian(range.to)+"&person="+p.id,dataDays:[range.to],pdf:tmp(1),xlsx:tmp(2)}
  ]};
  db.remember(db.verifyManifest(10,proof),bytes);
  db.mark(10,'prepared','sending');db.mark(10,'sending','sent');
 };
 return {app,events,db,folder,seed};
}

test('Official cache requires the exact range and upload contains original bytes plus capture time',async t=>{
 const {app,events,db,seed}=fixture(t);
 seed(wide);
 await app.callback(query('zip',wide),20);
 const file=events.find(x=>x.doc);
 assert.deepEqual(file.doc,bytes);
 assert.equal(file.owner,'8');
 assert.deepEqual(file.range,wide);
 assert.match(file.source,/PDF و Excel\*\n\nزمان دریافت داده: 1405-09-21 18:00 تهران/);
 assert.match(file.source,/شمارهٔ پیگیری: 20/);
 assert.equal(db.claim(),null);

 await app.callback(query('zip',day),21);
 assert.equal(events.filter(x=>x.doc).length,1);
 assert.match(events.at(-1).text,/شمارهٔ پیگیری: 21/);
 assert.deepEqual(db.claim(),{id:'21',range:day,gregorian:{from:'2026-12-12',to:'2026-12-12'}});
});

test('Explicit refresh queues a durable original download even with a valid saved ZIP',async t=>{
 const {app,events,db,folder,seed}=fixture(t);
 seed(day);
 await app.callback(query('refresh',day),22);
 await app.callback(query('refresh',day),22);
 assert.equal(events.filter(x=>x.doc).length,0);
 assert.equal(events.filter(x=>x.text?.includes('شمارهٔ پیگیری: 22')).length,1);
 const worker=new OriginalExports(folder,{now:()=>at});
 try{
  assert.deepEqual(worker.claim(),{id:'22',range:day,gregorian:{from:'2026-12-12',to:'2026-12-12'}});
  assert.equal(db.claim(),null);
 }finally{worker.close();}
});

test('Missing cached file becomes one durable download job and one acknowledgement only',async t=>{
 const {app,events,db,seed}=fixture(t);
 seed(day);
 const file=join(db.location,db.peek(day).name);
 assert.ok(existsSync(file));
 unlinkSync(file);
 await app.callback(query('zip',day),23);
 assert.equal(events.filter(x=>x.doc).length,0);
 assert.equal(events.filter(x=>x.text?.includes('شمارهٔ پیگیری: 23')).length,1);
 assert.deepEqual(db.claim(),{id:'23',range:day,gregorian:{from:'2026-12-12',to:'2026-12-12'}});
});

test('Asynchronous ZIP verification rejects same-size corruption and symbolic aliases',async t=>{
 const {db,folder,seed}=fixture(t);
 seed(day);
 assert.deepEqual((await db.cachedAsync(day)).bytes,bytes);
 const file=join(db.location,db.peek(day).name);
 const modified=Buffer.from(bytes);modified[10]^=1;
 writeFileSync(file,modified);
 assert.equal(await db.cachedAsync(day),null);
 unlinkSync(file);
 const target=join(folder,'fixture-source');writeFileSync(target,bytes);
 symlinkSync(target,file);
 assert.equal(await db.cachedAsync(day),null);
});

test('Official download registration has no pending-count cap and keeps a single durable FIFO consumer',async t=>{
 const {app,events,db,folder}=fixture(t);
 const spec={kind:'performance',range:day};
 for(let id=100;id<145;id++){
  if(id%2)assert.equal(db.requestReport(id,spec),'queued');
  else await app.callback(query('refresh',day),id);
 }
 assert.equal(db.size(),45);
 assert.equal(db.requestReport(100,spec),'duplicate');
 assert.equal(events.filter(x=>x.text?.includes('شمارهٔ پیگیری:')).length,23);
 const worker=new OriginalExports(folder,{now:()=>at});
 try{
  assert.equal(worker.claim().id,'100');
  assert.equal(db.claim(),null);
  worker.mark(100,'claimed','failed');
  assert.equal(db.claim().id,'101');
  assert.equal(worker.claim(),null);
 }finally{worker.close();}
});

test('An unconfirmed Bale upload is not retried or replaced with regenerated files',async t=>{
 let uploads=0;
 const {app,events,db,seed}=fixture(t,{archive:async()=>{uploads++;return undefined;}});
 seed(day);
 await app.callback(query('zip',day),25);
 assert.equal(uploads,1);
 assert.match(events.at(-1).text,/نتیجهٔ درخواست 25 قطعی نشد/);
 assert.equal(db.claim(),null);
});

test('Production bot does not expose the legacy hours-report renderer as a fallback',()=>{
 const launcher=readFileSync(new URL('../bot.mjs',import.meta.url),'utf8');
 const startup=readFileSync(new URL('../src/services/bot/main.mjs',import.meta.url),'utf8');
 assert.match(launcher,/src\/services\/bot\/main\.mjs/);
 assert.doesNotMatch(startup,/\brender\.py\b|\barchive\s*:/);
 assert.match(startup,/\boriginals\s*=\s*new OriginalExports/);
});
