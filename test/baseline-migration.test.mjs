import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {migrateBaseline} from '../src/migrations/001-finto-baseline.mjs';
import {OriginalExports} from '../src/adapters/finto/original-exports.mjs';
import {latestOriginal,incompleteView,readyCode,readyMenu} from '../src/app/ready-reports.mjs';

const scope={from:'1405/09/01',to:'1405/09/20'};
const t0=Date.UTC(2026,11,12,15);
const contentHash=x=>createHash('sha256').update(x).digest('hex');
const person={id:'p-synthetic',name:'پرسنل نمونه',code:'1000'};
function fixture(t) {
 const root=mkdtempSync(join(tmpdir(),'base-fixture-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const stateDir=join(root,'state'),bundle=join(root,'bundle'),exportsDir=join(bundle,'original-exports');
 for(const dir of [stateDir,bundle,exportsDir])mkdirSync(dir,{mode:0o700});
 const pretty={range:scope,month:{year:1405,month:9},year:1405};
 const kinds=[
  ['attendance','zip',null],
  ['performance','zip',{range:scope}],
  ['vacation-report','xlsx',{month:pretty.month}],
  ['vacation-details','xlsx',{year:pretty.year,scope:{person}}],
  ['project-report','xlsx',{range:scope,scope:{project:{name:'پروژهٔ نمونه'},person}}],
 ];
 const verified=kinds.map(([kind,format,other])=>{
  const content=Buffer.concat([Buffer.from('504b0304','hex'),Buffer.alloc(100),Buffer.from(kind)]);
  const sha256=contentHash(content),name=sha256+'.'+format;
  writeFileSync(join(exportsDir,name),content,{mode:0o600});
  const base={name,sha256,captured:t0,size:content.length};
  return other?{table:'catalog_files',row:{...base,format,selection:JSON.stringify({kind,...other})}}:
    {table:'files',row:{...base,range_key:scope.from+':'+scope.to,people:1}};
 });
 const summaries=[
  ['hours','rolling',scope,[{name:'پرسنل نمونه',rows:[]}]],
  ['leave','browser',null,{count:0,items:[]}],
  ['approval','recent',null,{text:'خلاصهٔ نمونه'}],
  ['incomplete','latest',scope,{people:[]}],
 ].map(([kind,key,range,data])=>({kind,key,range,data,captured:t0}));
 const body=Buffer.from(JSON.stringify({schema:1,migration:'001-finto-baseline',verified,summaries,
  roster:{captured:t0,people:[{id:person.id,first_name:'پرسنل',last_name:'نمونه',personnel_code:person.code,is_active:true}]}}));
 writeFileSync(join(bundle,'manifest.json'),body,{mode:0o600});
 return {stateDir,bundle,expectedDigest:contentHash(body),now:()=>t0,spoil:()=>writeFileSync(join(exportsDir,verified[0].row.name),'tampered')};
}
test('Private migration verifies seed, preserves empty queue and re-applies offline idempotently',async t=>{
 const v=fixture(t);
 const r=await migrateBaseline(v);
 assert.deepEqual(r,{migration:'001-finto-baseline',alreadyApplied:false,requestRowsCreated:0});
 assert.equal((await migrateBaseline(v)).alreadyApplied,true);
 const cache=new OriginalExports(v.stateDir,{now:v.now});t.after(()=>cache.close());
 assert.equal(cache.db.prepare("SELECT (SELECT count(*) FROM jobs)+(SELECT count(*) FROM catalog_jobs) n").get().n,0);
 assert.deepEqual(latestOriginal(cache,'a').range,scope);
 assert.equal(latestOriginal(cache,'y').spec.scope.person.id,person.id);
 const snapshots=new DatabaseSync(join(v.stateDir,'snapshots.sqlite'),{readOnly:true});t.after(()=>snapshots.close());
 assert.equal(snapshots.prepare('SELECT COUNT(*) n FROM snapshots').get().n,4);
});
test('Private migration rejects unexpected manifest digest and changed report content',async t=>{
 const v=fixture(t);
 await assert.rejects(migrateBaseline({...v,expectedDigest:'a'.repeat(64)}),/digest/);
 v.spoil();
 await assert.rejects(migrateBaseline(v),/(seed-size|seed-digest)/);
});
test('Ready-report menu limits dispatch to known types and dates its stored incomplete snapshot',()=>{
 assert.equal(readyCode('v4:rd:i'),'i');
 assert.equal(readyCode('v4:rd:unknown'),null);
 assert.equal(readyMenu({projectReports:false}).kb.inline_keyboard.flat().some(x=>x.callback_data==='v4:rd:j'),false);
 const view=incompleteView({range:scope,captured:t0,data:{people:[{name:person.name,dates:['1405/09/12']}]}});
 assert.match(view.parts[0],/1405\/09\/12/);
 assert.match(view.parts[0],/زمان برداشت/);
});
