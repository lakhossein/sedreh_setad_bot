import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync,statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SnapshotStore,makeCache,snapshotTime } from '../cache.mjs';
import { makeApp } from '../app.mjs';
import { latestProvider } from '../latest.mjs';
import { jalali,periodDays } from '../core.mjs';

const D=86400000, t0=+new Date('2026-12-12T14:30:00Z');
const person={id:'one',first_name:'آزمایشی',last_name:'فرد',personnel_code:'1',is_active:true};
const both={from:'1405/09/20',to:'1405/09/21'};
const day={from:'1405/09/21',to:'1405/09/21'};
const data=[{name:'یک نفر',code:'1',rows:[['1405/09/20',60,60,60,0,0],['1405/09/21',90,90,90,0,0]]}];
function fresh(t,now){
 const dir=mkdtempSync(join(tmpdir(),'finto-cache-'));
 const store=new SnapshotStore(dir,{now});
 t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
 return {dir,store};
}
function inputRange(range){
 const first=new Date(t0);
 const earliest=periodDays(range.from,jalali(first));
 const d0=+first-earliest*D;
 return Array.from({length:periodDays(range.from,range.to)+1},(_,i)=>
  ({date:jalali(new Date(d0+i*D)),total_time:{hour:'08',minute:'10'}}));
}
test('Database has private mode, slices a complete stored window and retains real snapshot time',t=>{
 const {dir,store}=fresh(t,()=>t0);
 store.put('hours','rolling',both,data,t0);
 assert.equal(statSync(join(dir,'snapshots.sqlite')).mode&0o777,0o600);
 assert.equal(store.work(day).captured,t0);
 assert.deepEqual(store.work(day).persons[0].rows,[data[0].rows[1]]);
 assert.match(snapshotTime(t0),/1405-09-21 18:00/);
 assert.equal(store.work({from:'1405/09/19',to:'1405/09/20'}),null);
});
test('Periodic refresh is due again after 30 minutes; on upstream failure the good timestamps survive',async t=>{
 let n=t0,broken=false,hits=0;
 const {store,dir}=fresh(t,()=>n);
 const finto={persons:async()=>[person],groups:async()=>[{id:'g'}],
  config:async()=>[{category_name:'مرخصی',category_enName:'vacation',category_items:[{enName:'vacation',configs:[]}]}],
  requests:async()=>{if(broken)throw new Error();return [{id:'L1',status:0,title:'مرخصی ساعتی',person,
    from_date:'1405/09/21 10:00',to_date:'1405/09/21 11:00'}];},
  timesheet:async r=>{hits++;if(broken)throw new Error();return [{person_id:'one',timesheet:inputRange(r)}];}};
 const cache=makeCache(store,finto,{now:()=>n});
 const a=await cache.refresh();
 assert.equal(a.value.hours,'updated');
 assert.equal(a.value.leave,'updated');
 assert.equal(cache.status().hours,t0);
 const latest=latestProvider(dir,cache);
 assert.match(latest('leave')[0],/زمان دریافت داده: 1405-09-21 18:00/);
 assert.match(latest('leave')[0],/۱ ساعت/);
 n+=10*60_000;
 assert.equal((await cache.refresh()).value.hours,'unchanged');
 assert.equal(hits,1);
 n+=20*60_000;broken=true;
 const b=await cache.refresh();
 assert.equal(b.value.hours,'stale');
 assert.equal(b.value.leave,'stale');
 assert.equal(cache.status().hours,t0);
 assert.equal(cache.status().leave,t0);
 assert.ok(cache.work(day));
});
test('Simultaneous refresh attempts yield one lease; expired leases can be recovered',async t=>{
 const {store}=fresh(t,()=>t0);
 let release;
 const pending=new Promise(r=>{release=r;});
 const a=store.locked('refresh',()=>pending);
 assert.equal((await store.locked('refresh',()=>1)).status,'busy');
 release(1);
 assert.equal((await a).value,1);
 assert.equal((await store.locked('refresh',()=>2)).value,2);
});
test('An on-demand cache refresh is durably acknowledged before processing completes',async t=>{
 const {store}=fresh(t,()=>t0);
 store.put('hours','rolling',both,data,t0);
 const events=[];
 let started,finish;
 const begun=new Promise(r=>{started=r;});
 const blocked=new Promise(r=>{finish=r;});
 const cache=makeCache(store,{},{now:()=>t0});
 cache.refresh=async()=>{events.push('work');started();await blocked;return {value:{status:cache.status()}};};
 const app=makeApp({owner:'7',now:()=>t0,cache,
  bale:{answer:async()=>{},send:async(_,msg)=>events.push(msg)}});
 const q={id:'cta',from:{id:7},message:{chat:{type:'private',id:7}},data:'v4:fresh'};
 const job=app.callback(q,999);
 await begun;
 assert.match(events[0],/درخواست شما ثبت شد و در حال پردازش است/);
 assert.match(events[0],/۹۹۹|999/);
 assert.equal(events[1],'work');
 assert.equal(store.db.prepare('SELECT status FROM work_receipts WHERE id=?').get('999').status,'processing');
 await app.callback(q,999);
 assert.equal(events.length,2);
 finish();
 await job;
 assert.match(events.at(-1),/وضعیت داده‌های ذخیره‌شده/);
 assert.equal(store.db.prepare('SELECT status FROM work_receipts WHERE id=?').get('999').status,'finished');
});

test('Bottom keyboard is persisted per owner only after a confirmed message',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'finto-setup-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const first=new SnapshotStore(dir,{now:()=>t0});
 const texts=[];
 let installation;
 const create=store=>makeApp({owner:'99',cache:makeCache(store,{}),now:()=>t0,bale:{
  send:async(_,msg,kb)=>{texts.push(msg);return kb?.is_persistent?installation:{message_id:10};}
 }});
 const p={text:'/start',chat:{id:99,type:'private'},from:{id:99}};
 let app=create(first);
 try{
  await app.message(p,1);
  assert.equal(first.bottomReady('99'),false);
  assert.equal(texts.length,2);
  installation={message_id:4};
  await app.message(p,2);
  assert.equal(first.bottomReady('99'),true);
  assert.equal(texts.length,4);
 }finally{first.close();}
 const reopened=new SnapshotStore(dir,{now:()=>t0});
 try{
  assert.equal(reopened.bottomReady('99'),true);
  assert.equal(reopened.bottomReady('98'),false);
  app=create(reopened);
  await app.message(p,3);
  assert.equal(texts.length,5);
 }finally{reopened.close();}
});
