import {DatabaseSync} from 'node:sqlite';
import {resolve} from 'node:path';
import {mkdirSync,chmodSync,statSync,existsSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {validRange} from './cache.mjs';
import {jalali,periodDays} from './core.mjs';
const ID=/^[1-9]\d{0,15}$/;
const ORIGIN='https://attendance.finto.ir/performance-audit';
const ZIP_LIMIT=44_000_000;
function idOf(id){
 if(!ID.test(String(id)))throw new Error('invalid-export-id');
 return String(id);
}
function key(range){
 const r=validRange(range);return r.from+':'+r.to;
}
export function gregorian(sh){
 const n=sh.slice(0,4);
 if(!/^1[34]\d\d$/.test(n))throw new Error('invalid-jalali');
 const first=Date.UTC(Number(n)+621,2,18,12);
 for(let i=0;i<370;i++){
  const d=new Date(first+i*86400000);
  if(jalali(d)===sh)return d.toISOString().slice(0,10);
 }
 throw new Error('invalid-jalali');
}
function digest(bytes){return createHash('sha256').update(bytes).digest('hex');}
export class OriginalExports {
 constructor(folder,{now=Date.now}={}) {
  this.now=now;
  this.location=resolve(folder,'original-exports');
  mkdirSync(this.location,{recursive:true,mode:0o700});
  if((statSync(this.location).mode&0o077)!==0)throw new Error('nonprivate-export-state');
  const dbPath=resolve(this.location,'exports.sqlite');
  this.db=new DatabaseSync(dbPath);
  chmodSync(dbPath,0o600);
  this.db.exec(`
   PRAGMA busy_timeout=4000;
   CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, from_date TEXT NOT NULL,to_date TEXT NOT NULL,
    created INTEGER NOT NULL,status TEXT NOT NULL, roster TEXT, touched INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS files (range_key TEXT PRIMARY KEY, captured INTEGER NOT NULL,
    name TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL, people INTEGER NOT NULL);
  `);
 }
 request(id,range){
  const r=validRange(range), t=this.now();
  const count=this.db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE status IN ('queued','claimed','prepared','sending')").get().n;
  if(count>=20)return 'full';
  const s=this.db.prepare('INSERT OR IGNORE INTO jobs VALUES(?,?,?,?,?,?,?)').run(idOf(id),r.from,r.to,t,'queued',null,t);
  return s.changes===1?'queued':'duplicate';
 }
 claim(){
  const t=this.now();
  // Allow exactly one active browser export. Expired claims are not replayed.
  this.db.prepare("UPDATE jobs SET status='interrupted', touched=? WHERE status IN ('claimed','prepared') AND touched<?").run(t,t-3600000);
  this.db.prepare("UPDATE jobs SET status='uncertain', touched=? WHERE status='sending' AND touched<?").run(t,t-3600000);
  const q=this.db.prepare(`UPDATE jobs SET status='claimed', touched=? WHERE id=(
   SELECT id FROM jobs WHERE status='queued' AND NOT EXISTS(SELECT 1 FROM jobs WHERE status IN ('claimed','prepared','sending'))
   ORDER BY created,id LIMIT 1) RETURNING id,from_date,to_date`).get(t);
  return q?{id:q.id,range:{from:q.from_date,to:q.to_date},gregorian:{from:gregorian(q.from_date),to:gregorian(q.to_date)}}:null;
 }
 roster(id,people){
  const safe=people.filter(p=>p.is_active===true).map(p=>({id:p.id,name:[p.first_name,p.last_name].filter(Boolean).join(' ')}));
  if(!safe.length||safe.length>150||new Set(safe.map(x=>x.id)).size!==safe.length||
   safe.some(x=>typeof x.id!=='string'||!/^[a-zA-Z\d_-]{1,100}$/.test(x.id)||!x.name||x.name.length>135))throw new Error('bad-active-roster');
  const result=this.db.prepare("UPDATE jobs SET roster=?, touched=? WHERE id=? AND status='claimed' AND roster IS NULL").run(JSON.stringify(safe),this.now(),idOf(id));
  if(result.changes!==1)throw new Error('job-not-claimable');
  return safe;
 }
 verifyManifest(id,proof){
  const job=this.db.prepare("SELECT * FROM jobs WHERE id=? AND status='claimed'").get(idOf(id));
  if(!job?.roster||proof?.source!==ORIGIN||proof?.range?.from!==job.from_date||proof?.range?.to!==job.to_date||
   !Array.isArray(proof.entries)||!Number.isSafeInteger(proof.checkedAt)||Math.abs(this.now()-proof.checkedAt)>3600000)throw new Error('unverified-browser-proof');
  const roster=JSON.parse(job.roster);
  if(proof.entries.length!==roster.length)throw new Error('incomplete-vendor-files');
  const from=gregorian(job.from_date),to=gregorian(job.to_date);
  const seen=new Set(), paths=new Set(), required=new Map(roster.map(p=>[p.id,p]));
  const files=proof.entries.map((e,i)=>{
   const person=required.get(e.personId);
   if(!person||seen.has(e.personId)||e.visiblePerson!==person.name)throw new Error('vendor-person-mismatch');
   const url=new URL(e.reportUrl);
   if(url.origin+url.pathname!==ORIGIN||url.searchParams.get('from')!==from||url.searchParams.get('to')!==to||
      url.searchParams.get('person')!==person.id||!Array.isArray(e.dataDays)||
      (!e.dataDays.length&&e.tableEmpty!==true)||(e.dataDays.length&&e.tableEmpty===true))throw new Error('vendor-filter-mismatch');
   for(const day of e.dataDays){
    if(typeof day!=='string'||day<job.from_date||day>job.to_date)throw new Error('report-row-outside-range');
    periodDays(job.from_date,day);
   }
   seen.add(e.personId);
   for(const file of [e.pdf,e.xlsx]){
    if(typeof file!=='string'||!/^\/opt\/codex\/downloads\/[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(file)||paths.has(file))throw new Error('unexpected-download-path');
    paths.add(file);
   }
   const clean=person.name.normalize('NFKC').replace(/[^\p{L}\p{M}\p{N} _-]+/gu,'').trim().slice(0,85);
   return {label:String(i+1).padStart(3,'0')+' - '+(clean||'پرسنل'),pdf:e.pdf,xlsx:e.xlsx};
  });
  return {id:idOf(id),range:{from:job.from_date,to:job.to_date},captured:proof.checkedAt,files};
 }
 remember(checked, bytes){
  if(!Buffer.isBuffer(bytes)||bytes.length<64||bytes.length>ZIP_LIMIT||bytes.subarray(0,4).toString('hex')!=='504b0304')throw new Error('invalid-zip');
  const ck=key(checked.range), sha=digest(bytes);
  const name=sha+'.zip', path=resolve(this.location,name), temp=path+'.'+idOf(checked.id)+'.tmp';
  if(!existsSync(path)){
   writeFileSync(temp,bytes,{flag:'wx',mode:0o600,flush:true});renameSync(temp,path);
  }
  this.db.exec('BEGIN IMMEDIATE');
  try{
   const x=this.db.prepare("UPDATE jobs SET status='prepared', touched=? WHERE id=? AND status='claimed'").run(this.now(),idOf(checked.id));
   if(x.changes!==1)throw new Error('job-not-held');
   this.db.prepare(`INSERT INTO files VALUES(?,?,?,?,?,?) ON CONFLICT(range_key) DO UPDATE SET
     captured=excluded.captured,name=excluded.name,sha256=excluded.sha256,size=excluded.size,people=excluded.people
     WHERE excluded.captured>=files.captured`).run(ck,checked.captured,name,sha,bytes.length,checked.files.length);
   this.db.exec('COMMIT');
  }catch(e){this.db.exec('ROLLBACK');throw e;}
  return {bytes,captured:checked.captured,count:checked.files.length};
 }
 peek(range){
  const r=this.db.prepare('SELECT * FROM files WHERE range_key=? AND captured>=?').get(key(range),this.now()-7*86400000);
  return r&&/^[0-9a-f]{64}\.zip$/.test(r.name)?{...r}:null;
 }
 cached(range){
  const r=this.peek(range);if(!r)return null;
  const path=resolve(this.location,r.name);
  if(!existsSync(path)||statSync(path).size!==r.size||r.size>ZIP_LIMIT)return null;
  const bytes=readFileSync(path);
  if(digest(bytes)!==r.sha256)return null;
  return {bytes,captured:r.captured,count:r.people};
 }
 mark(id,from,to){
  const transitions={claimed:['failed'],prepared:['sending','failed'],sending:['sent','uncertain']};
  if(!transitions[from]?.includes(to))throw new Error('invalid-transition');
  const r=this.db.prepare('UPDATE jobs SET status=?, touched=? WHERE id=? AND status=?').run(to,this.now(),idOf(id),from);
  if(r.changes!==1)throw new Error('transition-failed');
 }
 close(){this.db.close();}
}
export {ORIGIN as ORIGINAL_Finto_URL};
