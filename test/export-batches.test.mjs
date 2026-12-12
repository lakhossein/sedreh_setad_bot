import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {OriginalExports,ORIGINAL_Finto_URL,gregorian} from '../src/adapters/finto/original-exports.mjs';
import {splitReportRange,validRange} from '../src/domain/report-range.mjs';
import {periodDays} from '../src/domain/attendance.mjs';
import {sendBatch} from '../src/app/report-batch-delivery.mjs';
import {run} from '../src/services/exports/main.mjs';
import {makeApp} from '../src/app/router.mjs';

const at=Date.UTC(2026,11,12,14,30);
const long={from:'1404/12/25',to:'1405/09/21'};
const day={from:'1405/09/21',to:'1405/09/21'};
const people=[{id:'test-person',first_name:'نام',last_name:'نمونه',personnel_code:'42',is_active:true}];
const path=i=>'/opt/codex/downloads/01234567-1111-2222-3333-0123456789ab/'+i+'1234567-1111-2222-3333-0123456789ab';
const report=(r,i=7)=>{const b=Buffer.alloc(75,i);b.write('504b0304',0,'hex');b.write(r.from,8);return b;};
const proof=(range,roster=people)=>({source:ORIGINAL_Finto_URL,range,checkedAt:at,entries:roster.map((p,i)=>({
 personId:p.id,visiblePerson:p.first_name+' '+p.last_name,
 reportUrl:ORIGINAL_Finto_URL+'?from='+gregorian(range.from)+'&to='+gregorian(range.to)+'&person='+p.id,
 dataDays:[range.from],pdf:path(i*2+1),xlsx:path(i*2+2),
}))});
const selection={kind:'project-report',range:long,scope:{project:{name:'پروژه نمونه'},person:{name:'نام نمونه'}}};

function fixture(t){
 const root=mkdtempSync(join(tmpdir(),'finto-batch-'));
 const db=new OriginalExports(root,{now:()=>at});
 const delivered=[], log=[];
 let directoryReads=0;
 const runCLI=(args,input,extra={})=>run({args,env:{STATE_DIR:root,BALE_OWNER_ID:'80'},now:()=>at,
  io:{log:x=>log.push(x),error:x=>log.push(x)},read:()=>JSON.stringify(input),
  fintoFor:()=>({persons:async()=>{directoryReads++;return people;}}),
  baleFor:()=>({
    document:async(id,bytes,name,msg,mime)=>{delivered.push({id,bytes,name,msg,mime});return {message_id:delivered.length};},
    archive:async(id,bytes,range,msg)=>{delivered.push({id,bytes,range,msg});return {message_id:delivered.length};},
  }),
  pack:async doc=>report(doc.range??doc.spec.range,doc.files.length),...extra});
 t.after(()=>{db.close();rmSync(root,{force:true,recursive:true});});
 const claim=async()=>{
  assert.equal(await runCLI(['claim']),0);
  return JSON.parse(log.at(-1));
 };
 return {db,delivered,log,claim,runCLI,rosterReads:()=>directoryReads};
}

function readOuterZip(bytes){
 const result=spawnSync('/usr/bin/python3',['-c',
  'import io,json,sys,zipfile; z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())); assert z.testzip() is None; print(json.dumps({n:z.read(n).hex() for n in z.namelist()}))'],
 {input:bytes,encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);
 return Object.values(JSON.parse(result.stdout)).map(hex=>Buffer.from(hex,'hex'));
}

test('Canonical long Jalali ranges cross a year without gaps and leave strict vendor range validation in place',()=>{
 assert.throws(()=>validRange(long));
 const parts=splitReportRange(long);
 assert.equal(parts[0].from,long.from);
 assert.equal(parts.at(-1).to,long.to);
 assert.ok(parts.length>2);
 assert.ok(parts.every(p=>periodDays(p.from,p.to)<93));
 assert.equal(parts.reduce((n,p)=>n+periodDays(p.from,p.to)+1,0),periodDays(long.from,long.to)+1);
 for(let i=1;i<parts.length;i++)assert.equal(periodDays(parts[i-1].to,parts[i].from),1);
 assert.throws(()=>splitReportRange({from:long.to,to:long.from}));
 assert.throws(()=>splitReportRange({from:'1404/12/30',to:long.to}));
});

test('A long attendance request has one receipt, one active claim, stable roster, no partial delivery, and exact cached original parts',async t=>{
 const {db,claim,delivered,runCLI,rosterReads}=fixture(t);
 const events=[];
 const app=makeApp({owner:'80',bale:{answer:async()=>{},send:async(owner,text)=>events.push(text)},
  now:()=>at,originals:db});
 const update={id:'tap',from:{id:80},message:{chat:{type:'private',id:80}},data:'v4:zip:1404-12-25:1405-09-21'};
 await app.callback(update,401);
 await app.callback(update,401);
 assert.equal(events.filter(s=>s.includes('شمارهٔ پیگیری: 401')).length,1);
 const parts=splitReportRange(long);
 for(let i=0;i<parts.length;i++){
   const q=await claim();
   assert.equal(q.id,'401');assert.deepEqual(q.segment,{index:i+1,total:parts.length});
   assert.deepEqual(q.requestedRange,long);assert.deepEqual(q.range,parts[i]);
   assert.equal(await claim(),null);
   if(i===0)assert.equal(await runCLI(['submit','401'],proof(long)),1);
   assert.equal(await runCLI(['submit','401'],proof(q.range)),0);
   if(i<parts.length-1){
     assert.equal(delivered.length,0);
     assert.equal(db.cachedBatch(long),null);
   }
 }
 assert.equal(rosterReads(),1);
 assert.equal(delivered.length,1);
 assert.match(delivered[0].msg,/شمارهٔ پیگیری: 401/);
 assert.equal(delivered[0].id,'80');
 assert.deepEqual(readOuterZip(delivered[0].bytes),parts.map(r=>report(r,1)));
 assert.equal(db.cachedBatch(long).parts.length,parts.length);
 assert.equal(db.cachedBatch(parts[0]),null);
 assert.equal(await runCLI(['submit','401'],proof(parts.at(-1))),1);
});

test('Long project uses only the verified person/project and segment range, then delivers vendor worksheets unchanged',async t=>{
 const {db,claim,delivered,runCLI,rosterReads}=fixture(t);
 assert.equal(db.requestReport(405,selection),'queued');
 const windows=splitReportRange(long);
 for(let i=0;i<windows.length;i++){
  const q=await claim();
  assert.equal(q.id,'405');
  assert.equal(q.scope.person.id,'test-person');
  assert.deepEqual(q.range,windows[i]);
  assert.equal(q.scope.project.name,'پروژه نمونه');
  const filters={range:q.range,person:{id:'test-person',name:'نام نمونه'},project:{name:'پروژه نمونه',unique:true}};
  const p={kind:q.kind,source:q.source,checkedAt:at,entries:[{reportUrl:q.source,filters,xlsx:path(1)}]};
  if(i===0)assert.equal(await runCLI(['submit','405'],{...p,entries:[{...p.entries[0],filters:{...filters,range:long}}]}),1);
  assert.equal(await runCLI(['submit','405'],p),0);
  if(i<windows.length-1)assert.equal(delivered.length,0);
 }
 assert.equal(rosterReads(),1);
 assert.deepEqual(readOuterZip(delivered[0].bytes),windows.map(r=>report(r,1)));
 assert.equal(db.cachedReportBatch(selection).parts.length,windows.length);
});

test('Cached report overload queues the same receipt and the worker reuses the file without a fresh roster read',async t=>{
 const {db,claim,delivered,runCLI,rosterReads}=fixture(t);
 db.request(406,day);await claim();
 assert.equal(await runCLI(['submit','406'],proof(day)),0);
 const events=[];
 const app=makeApp({owner:'80',bale:{answer:async()=>{},send:async(owner,text)=>events.push(text)},
  now:()=>at,originals:db,background:{offer:()=>null}});
 await app.callback({id:'tap',from:{id:80},message:{chat:{type:'private',id:80}},data:'v4:zip:1405-09-21:1405-09-21'},407);
 assert.equal(events.length,1);
 assert.match(events[0],/شمارهٔ پیگیری: 407/);
 assert.equal(await claim(),null);
 assert.equal(rosterReads(),1);
 assert.equal(delivered.length,2);
 assert.deepEqual(delivered[0].bytes,delivered[1].bytes);
 assert.match(delivered[1].msg,/شمارهٔ پیگیری: 407/);
});

test('Small packaging cap sends numbered verified parts with no repeated or later send after ambiguous outcome',async t=>{
 const {db}=fixture(t);
 const parts=[day,day,day].map((r,i)=>({range:r,captured:at,...db.batches.stage('408',1,i+1,'zip',report(r,i))}));
 let sent=[];
 const options={batch:{parts,range:day,captured:at},storage:db.batches,owner:'80',id:408,title:'آزمایشی',maxBytes:200,
  bale:{document:async(owner,bytes,name,caption)=>{sent.push({name,caption,bytes});return sent.length===1?{message_id:41}:null;}}};
 await assert.rejects(()=>sendBatch(options),/unconfirmed-part/);
 assert.equal(sent.length,2);
 assert.match(sent[0].caption,/قسمت 1 از 3.*1405\/09\/21/);
 assert.deepEqual(sent[0].bytes,report(day,0));
 assert.deepEqual(sent[1].bytes,report(day,1));
 await assert.rejects(()=>sendBatch(options),/duplicate-or-unconfirmed-part/);
 assert.equal(sent.length,2);
 assert.deepEqual(db.db.prepare('SELECT status,message_id FROM export_delivery_receipts WHERE id=? ORDER BY part').all('408').map(x=>({...x})),[
  {status:'sent',message_id:41},{status:'sending',message_id:null},
 ]);
});

test('Oversized attendance archive divides verified personnel pairs without changing their original date range',async t=>{
 const {db,claim,delivered,runCLI}=fixture(t);
 const roster=[...people,{id:'second-person',first_name:'نفر',last_name:'دوم',personnel_code:'43',is_active:true}];
 db.request(410,day);
 assert.equal(await runCLI(['claim'],null,{fintoFor:()=>({persons:async()=>roster})}),0);
 assert.equal(await claim(),null);
 const seen=[];
 const pack=async doc=>{
  seen.push(doc.files.map(f=>f.label));
  assert.deepEqual(doc.range,day);
  if(doc.files.length>1)throw new Error('fixture archive too large');
  return report(doc.range,doc.files[0].label.startsWith('001')?1:2);
 };
 assert.equal(await runCLI(['submit','410'],proof(day,roster),{pack}),0);
 assert.equal(seen.length,3);
 assert.deepEqual(seen[0],[...seen[1],...seen[2]]);
 assert.equal(delivered.length,1);
 assert.deepEqual(readOuterZip(delivered[0].bytes),[report(day,1),report(day,2)]);
 assert.equal(db.cachedBatch(day).parts.length,2);
});

test('An expired read-only claim recovers boundedly; an upload checkpoint is never replayed',t=>{
 const root=mkdtempSync(join(tmpdir(),'finto-batch-recovery-'));
 let time=at, db=new OriginalExports(root,{now:()=>time});
 t.after(()=>{db.close();rmSync(root,{force:true,recursive:true});});
 db.request(411,long);
 const first=db.claim();
 assert.equal(first.segment.index,1);
 time+=3600001;
 db.close();db=new OriginalExports(root,{now:()=>time});
 assert.deepEqual(db.claim(),first);
 time+=3600001;
 assert.deepEqual(db.claim(),first);
 time+=3600001;
 assert.equal(db.claim(),null);
 assert.equal(db.db.prepare('SELECT status FROM jobs WHERE id=?').get('411').status,'interrupted');
 db.request(412,day);
 assert.equal(db.claim().id,'412');
 db.mark(412,'claimed','prepared');db.mark(412,'prepared','sending');
 time+=3600001;
 assert.equal(db.claim(),null);
 assert.equal(db.db.prepare('SELECT status FROM jobs WHERE id=?').get('412').status,'uncertain');
});

test('Busy browser still allows durable cached receipt and fast menu without opening or uploading a second report',async t=>{
 const {db,claim,delivered,runCLI}=fixture(t);
 db.request(413,day);await claim();assert.equal(await runCLI(['submit','413'],proof(day)),0);
 db.request(414,long);assert.equal((await claim()).id,'414');
 const events=[];
 const app=makeApp({owner:'80',now:()=>at,originals:db,
  bale:{answer:async()=>{},send:async(_,txt)=>events.push(txt),archive:async()=>assert.fail('Second upload while worker held')}});
 const query=data=>({id:'tap',from:{id:80},message:{chat:{type:'private',id:80}},data});
 await app.callback(query('v4:zip:1405-09-21:1405-09-21'),415);
 await app.callback(query('v4:home'),416);
 assert.equal(events.length,2);
 assert.match(events[0],/شمارهٔ پیگیری: 415/);assert.match(events[1],/بازوی ستاد سدره/);
 assert.equal(db.size(),2);
 assert.equal(await claim(),null);
 db.mark(414,'claimed','failed');
 assert.equal(await claim(),null);
 assert.equal(delivered.length,2);
 assert.match(delivered[1].msg,/شمارهٔ پیگیری: 415/);
});
