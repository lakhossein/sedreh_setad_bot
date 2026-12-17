import { DatabaseSync } from 'node:sqlite';
import { chmodSync,existsSync,mkdirSync,readFileSync,readdirSync,statSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { jalali,shortWindow,rowsForArchive,periodDays } from '../../domain/attendance.mjs';
import {validRange,validReportRange} from '../../domain/report-range.mjs';
export {stamp,snapshotTime,validRange} from '../../domain/report-range.mjs';
import { leaveReport } from '../../domain/leave.mjs';
const HALF_HOUR=30*60_000, DAY=86400000;
const slot=t=>Math.floor(t/HALF_HOUR);
const fold=s=>String(s??'').normalize('NFKC').replace(/[يى]/g,'ی').replace(/ك/g,'ک').replace(/[\u200c\s]+/g,' ').trim();
const key=r=>r.from+':'+r.to;
function fit(row,range){
 if(row.from_date>range.from||row.to_date<range.to)return false;
 return true;
}
function cleanDateTime(value){
 const raw=fold(value);
 const m=/^(\d{4})[-/](\d{2})[-/](\d{2})(?:[T ](\d{2}:\d{2})(?::\d{2})?)?$/.exec(raw);
 if(!m)return '';
 let date=m.slice(1,4).join('/');
 if(/^20/.test(date)){
  const iso=m.slice(1,4).join('-');
  const at=new Date(iso+'T12:00:00Z');
  if(!Number.isFinite(+at)||at.toISOString().slice(0,10)!==iso)return '';
  date=jalali(at);
 }
 return date+(m[4]?' '+m[4]:'');
}
export class SnapshotStore {
 constructor(folder,{now=Date.now,busyMs=4000}={}) {
  if(!Number.isSafeInteger(busyMs)||busyMs<0||busyMs>4000)throw new RangeError('busy-timeout');
  this.now=now;
  this.folder=resolve(folder);
  mkdirSync(this.folder,{recursive:true,mode:0o700});
  if((statSync(this.folder).mode&0o077)!==0)throw new Error('non-private-state');
  const path=resolve(folder,'snapshots.sqlite');
  this.db=new DatabaseSync(path);
  chmodSync(path,0o600);
  this.db.exec(`
    PRAGMA busy_timeout=${busyMs};
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS snapshots(kind TEXT NOT NULL, k TEXT NOT NULL, from_date TEXT NOT NULL,
      to_date TEXT NOT NULL, captured INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(kind,k));
    CREATE TABLE IF NOT EXISTS watches(k TEXT PRIMARY KEY, from_date TEXT NOT NULL,to_date TEXT NOT NULL, touched INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS leases(k TEXT PRIMARY KEY, token TEXT NOT NULL, until INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS work_receipts(id TEXT PRIMARY KEY, kind TEXT NOT NULL, range_key TEXT NOT NULL,
      status TEXT NOT NULL, registered INTEGER NOT NULL, touched INTEGER NOT NULL);
  `);
  for(const suffix of ['-wal','-shm'])if(existsSync(path+suffix))chmodSync(path+suffix,0o600);
 }
 put(kind,k,range,data,captured=this.now()){
  const json=JSON.stringify(data);
  if(!Number.isSafeInteger(captured)||!json||Buffer.byteLength(json)>12_000_000)throw new Error('invalid-snapshot');
  const r=range?validRange(range):{from:'',to:''};
  this.db.prepare(`INSERT INTO snapshots VALUES(?,?,?,?,?,?) ON CONFLICT(kind,k) DO UPDATE SET
   from_date=excluded.from_date,to_date=excluded.to_date,captured=excluded.captured,data=excluded.data
   WHERE excluded.captured>=snapshots.captured`).run(kind,k,r.from,r.to,captured,json);
 }
 read(kind,k){
  const r=this.db.prepare('SELECT * FROM snapshots WHERE kind=? AND k=?').get(kind,k);
  return r?{captured:r.captured,range:{from:r.from_date,to:r.to_date},data:JSON.parse(r.data)}:null;
 }
 work(r){
  const range=validRange(r), rows=this.db.prepare("SELECT * FROM snapshots WHERE kind='hours' AND from_date<=? AND to_date>=? ORDER BY captured DESC").all(range.from,range.to);
  const expected=periodDays(range.from,range.to)+1;
  for(const row of rows){
   if(!fit(row,range))continue;
   const parsed=JSON.parse(row.data);
   const people=parsed.map(p=>({...p,rows:p.rows.filter(d=>d[0]>=range.from&&d[0]<=range.to)}));
   if(!people.every(p=>p.rows.length===expected))continue;
   return {captured:row.captured,persons:people,range};
  }
  return null;
 }
 touch(r) {
  const range=validRange(r);
  this.db.prepare('INSERT INTO watches VALUES(?,?,?,?) ON CONFLICT(k) DO UPDATE SET touched=excluded.touched').run(key(range),range.from,range.to,this.now());
 }
 watched(){return this.db.prepare('SELECT from_date AS "from",to_date AS "to" FROM watches WHERE touched>=? ORDER BY touched DESC LIMIT 3').all(this.now()-7*DAY);}
 prune(){
  this.db.prepare('DELETE FROM watches WHERE touched<?').run(this.now()-7*DAY);
  this.db.prepare("DELETE FROM work_receipts WHERE touched<? AND status IN ('finished','unconfirmed','interrupted')").run(this.now()-30*DAY);
  this.db.exec("DELETE FROM snapshots WHERE kind='hours' AND k<>'rolling' AND k NOT IN (SELECT k FROM snapshots WHERE kind='hours' AND k<>'rolling' ORDER BY captured DESC LIMIT 12)");
 }
 bottomReady(owner){
  if(!/^[1-9]\d{1,19}$/.test(owner??''))return false;
  return this.db.prepare("SELECT value FROM settings WHERE k=?").get('bottom-keyboard:'+owner)?.value==='confirmed';
 }
 markBottom(owner){
  if(!/^[1-9]\d{1,19}$/.test(owner??''))throw new Error('invalid-keyboard-owner');
  this.db.prepare("INSERT INTO settings VALUES(?,'confirmed') ON CONFLICT(k) DO UPDATE SET value=excluded.value").run('bottom-keyboard:'+owner);
 }
 register(id,kind,range) {
  if(!/^[1-9]\d{0,15}$/.test(String(id))||!['zip','refresh','fresh','visual','catalog','roster','leave-review'].includes(kind))throw new Error('invalid-job');
  const t=this.now();
  const r=range?key(['zip','catalog'].includes(kind)?validReportRange(range):validRange(range)):'';
  return this.db.prepare('INSERT OR IGNORE INTO work_receipts VALUES(?,?,?,?,?,?)').run(String(id),kind,r,'registered',t,t).changes===1;
 }
 transition(id,status){
  if(!/^[1-9]\d{0,15}$/.test(String(id))||!['processing','finished','unconfirmed','interrupted'].includes(status))throw new Error('invalid-job-state');
  this.db.prepare('UPDATE work_receipts SET status=?, touched=? WHERE id=?').run(status,this.now(),String(id));
 }
 recoverInterrupted(){
  this.db.prepare("UPDATE work_receipts SET status='interrupted', touched=? WHERE status IN ('registered','processing')").run(this.now());
 }
 async locked(k,fn){
  const token=randomUUID(),t=this.now();
  const op=this.db.prepare('INSERT INTO leases VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET token=excluded.token, until=excluded.until WHERE leases.until<?').run(k,token,t+440000,t);
  if(!op.changes)return {status:'busy'};
  try{return {status:'ok',value:await fn()};}
  finally{this.db.prepare('DELETE FROM leases WHERE k=? AND token=?').run(k,token);}
 }
 close(){ this.db.close(); }
}
export function makeCache(store,finto,{now=Date.now,roster}={}){
 async function updateHours(range,k){
  const r=validRange(range);
  const people=(await finto.persons(true)).filter(x=>x.is_active===true);
  const ids=people.map(x=>x.id);
  if(ids.some(id=>typeof id!=='string'||!id)||new Set(ids).size!==ids.length)throw new Error('bad-roster');
  const output=ids.length?rowsForArchive(people,await finto.timesheet(r,ids),r):[];
  const t=now();
  store.put('hours',k??key(r),r,output,t);
  return {captured:t,count:output.length};
 }
 function importApproval(){
  try {
   const path=resolve(store.folder,'approval-latest.json');
   const r=JSON.parse(readFileSync(path,'utf8'));
   if(r.status==='confirmed'&&typeof r.text==='string'&&r.text.length<=3000)store.put('approval','recent',null,{text:r.text,...(Number.isSafeInteger(r.confirmed_count)&&r.confirmed_count>=0?{confirmed_count:r.confirmed_count}:{})},Date.parse(r.created)||Math.round(statSync(path).mtimeMs));
  } catch {}
 }
 function importLeave(){
  try {
   const folder=resolve(store.folder,'leave-reports');
   const files=readdirSync(folder).filter(x=>/^(?:manual-)?\d{4}-\d{2}-\d{2}-(?:10|12|14|21|\d{4})\.json$/.test(x))
    .map(x=>JSON.parse(readFileSync(resolve(folder,x),'utf8')))
    .filter(x=>x.status==='confirmed'&&Array.isArray(x.items)&&x.count===x.items.length&&Number.isFinite(Date.parse(x.created)))
    .sort((a,b)=>Date.parse(b.created)-Date.parse(a.created));
   const r=files[0];
   if(r)store.put('leave','browser',null,{count:r.count,items:r.items},Date.parse(r.created));
  } catch {}
 }
 function rosterCaptured(){
  try{return roster?.snapshot()?.captured??null;}catch{return null;}
 }
 async function updateLeave(peoplePromise){
  const at=new Date(now());
  const range={from:jalali(new Date(+at-30*DAY)),to:jalali(new Date(+at+30*DAY))};
  const [configs,people,groups]=await Promise.all([finto.config(),peoplePromise??finto.persons(false),finto.groups()]);
  const leaves=configs.filter(x=>x.category_enName==='vacation'&&fold(x.category_name)==='مرخصی');
  if(leaves.length!==1||!Array.isArray(leaves[0].category_items))throw new Error('unverified-leave-types');
  const items=leaves[0].category_items, groupIds=groups.map(x=>x.id), peopleCodes=people.map(p=>String(p.personnel_code??''));
  const types=[...new Set(items.flatMap(i=>[i.enName,...(i.configs??[]).filter(x=>x.is_active===true).map(x=>x.enName)]))];
  if(!types.length||types.some(k=>typeof k!=='string'||!/^[\w-]+$/.test(k))||
     !groupIds.length||groupIds.some(x=>typeof x!=='string'||!x)||peopleCodes.some(x=>!x))throw new Error('unverified-filters');
  const rs=people.length?await finto.requests(range,types,groupIds,[...new Set(peopleCodes)]):[];
  const mapped=rs.map(r=>{
    if(![0,'0'].includes(r.status)||!/^مرخصی(?:\s|$|[(:])/.test(fold(r.title)))throw new Error('unverified-leave-row');
    return {id:r.id,name:fold([r.person?.first_name,r.person?.last_name].filter(Boolean).join(' ')),
      title:r.title,from:cleanDateTime(r.from_date),to:cleanDateTime(r.to_date)};
  });
  const t=now(), report=leaveReport({company:'دفتر مرکزی ویراپردازان سدره',status:'در دست بررسی',complete:true,rows:mapped},new Date(t));
  store.put('leave','auto',range,{count:report.count,items:report.items},t);
  return {captured:t,count:report.count};
 }
 return {
  work:r=>store.work(r),
  incomplete:()=>store.read('incomplete','latest'),
  bottomReady:owner=>store.bottomReady(owner),
  markBottom:owner=>store.markBottom(owner),
  register:(id,kind,r)=>store.register(id,kind,r),
  transition:(id,status)=>store.transition(id,status),
  record:r=>store.touch(r),
  async exact(r) {
   const range=validRange(r);
   store.touch(range);
   const x=await store.locked('refresh',()=>updateHours(range,key(range)));
   return {...x,snapshot:store.work(range)};
  },
  async refresh({force=false}={}){
   return store.locked('refresh',async()=>{
    importApproval();importLeave();
    const oldHours=store.read('hours','rolling'),oldLeave=store.read('leave','auto');
    const hoursNeeded=force||!oldHours||slot(now())>slot(oldHours.captured);
    const leaveNeeded=force||!oldLeave||slot(now())>slot(oldLeave.captured);
    const lastRoster=rosterCaptured();
    const rosterNeeded=!!roster&&(force||lastRoster===null||slot(now())>slot(lastRoster));
    const people=(rosterNeeded||leaveNeeded)?Promise.resolve().then(()=>finto.persons(false)):null;
    if(people)void people.catch(()=>{}); // updateHours can take time before we await this request.
    const refreshingRoster=rosterNeeded?roster.refresh({persons:active=>{
      if(active!==false)throw new Error('official-full-roster-only');return people;
    }}).then(()=> 'updated',()=> 'stale'):null;
    const range=shortWindow(new Date(now()),31);
    const results={hours:'unchanged',leave:'unchanged',outside:0,...(roster?{roster:'unchanged'}:{})};
    if(hoursNeeded){
      try {await updateHours(range,'rolling');results.hours='updated';}catch{results.hours='stale';}
    }
    if(leaveNeeded){
      try {await updateLeave(people);results.leave='updated';}catch{results.leave='stale';}
    }
    if(hoursNeeded&&!force)for(const w of store.watched()){
     if(w.from>=range.from&&w.to<=range.to)continue;
     try{await updateHours(w,key(w));results.outside++;}catch{}
    }
    if(refreshingRoster)results.roster=await refreshingRoster;
    store.prune();
    return {...results,status:this.status()};
   });
  },
  status(){
   return {hours:store.read('hours','rolling')?.captured??null,leave:this.leave()?.captured??null,
    approval:store.read('approval','recent')?.captured??null,...(roster?{roster:rosterCaptured()}:{})};
  },
  approval(){importApproval();return store.read('approval','recent');},
  leave(){
   importLeave();
   const x=store.read('leave','auto'), y=store.read('leave','browser');
   return x&&(!y||x.captured>=y.captured)?x:y;
  }
 };
}
