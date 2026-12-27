import {DatabaseSync} from 'node:sqlite';
import {resolve} from 'node:path';
import {constants,mkdirSync,chmodSync,statSync,existsSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {open} from 'node:fs/promises';
import {createHash,webcrypto} from 'node:crypto';
import {validReportRange,validRange} from '../../domain/report-range.mjs';
import {ExportBatches,FILE_LIMIT as ZIP_LIMIT} from './export-batches.mjs';
import {jalali,periodDays} from '../../domain/attendance.mjs';
import {reports,reportKey,selectReport,nameOf,personIdentity,verifyCatalogProof} from '../../domain/report-catalog.mjs';
const ID=/^[1-9]\d{0,15}$/;
const ORIGIN='https://attendance.finto.ir/performance-audit';
const downloadPath=path=>typeof path==='string'&&/^\/opt\/codex\/downloads\/[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(path);
const active="status IN ('queued','claimed','prepared','sending')";
const held="status IN ('claimed','prepared','sending')";

function idOf(id){
 if(!ID.test(String(id)))throw new Error('invalid-export-id');
 return String(id);
}
function key(range){
 const r=validReportRange(range);return r.from+':'+r.to;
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
 constructor(folder,{now=Date.now,busyMs=4000}={}) {
  if(!Number.isSafeInteger(busyMs)||busyMs<0||busyMs>4000)throw new RangeError('busy-timeout');
  this.now=now;
  this.location=resolve(folder,'original-exports');
  mkdirSync(this.location,{recursive:true,mode:0o700});
  if((statSync(this.location).mode&0o077)!==0)throw new Error('nonprivate-export-state');
  const dbPath=resolve(this.location,'exports.sqlite');
  this.db=new DatabaseSync(dbPath);
  chmodSync(dbPath,0o600);
  this.db.exec(`
   PRAGMA busy_timeout=${busyMs};
   CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, from_date TEXT NOT NULL,to_date TEXT NOT NULL,
    created INTEGER NOT NULL,status TEXT NOT NULL, roster TEXT, touched INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS files (range_key TEXT PRIMARY KEY, captured INTEGER NOT NULL,
    name TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL, people INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS catalog_jobs (id TEXT PRIMARY KEY, selection TEXT NOT NULL,
    created INTEGER NOT NULL,status TEXT NOT NULL, person TEXT, touched INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS export_reuse_cache (id TEXT PRIMARY KEY);
   CREATE TABLE IF NOT EXISTS export_read_retries (id TEXT PRIMARY KEY, retries INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS jobs_status_order ON jobs(status,created,id);
   CREATE INDEX IF NOT EXISTS catalog_jobs_status_order ON catalog_jobs(status,created,id);
   CREATE TABLE IF NOT EXISTS catalog_files (selection TEXT PRIMARY KEY, captured INTEGER NOT NULL,
    name TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL, format TEXT NOT NULL);
  `);
  this.batches=new ExportBatches(this.db,this.location,this.now);
 }
 transaction(run){
  this.db.exec('BEGIN IMMEDIATE');
  try{const out=run();this.db.exec('COMMIT');return out;}
  catch(e){this.db.exec('ROLLBACK');throw e;}
 }
 existing(id){
  return Boolean(this.db.prepare('SELECT id FROM jobs WHERE id=? UNION ALL SELECT id FROM catalog_jobs WHERE id=?').get(id,id));
 }
 size(){
  return this.db.prepare(`SELECT (SELECT COUNT(*) FROM jobs WHERE ${active})+(SELECT COUNT(*) FROM catalog_jobs WHERE ${active}) AS n`).get().n;
 }
 // Latest stored export lookup for ready-file menus; keeps SQL inside the adapter.
 latestRangeKey(cutoff){
  return this.db.prepare('SELECT range_key FROM files WHERE captured>=? ORDER BY captured DESC LIMIT 1').get(cutoff)?.range_key??null;
 }
 latestSelection(kind,cutoff){
  const row=this.db.prepare("SELECT selection FROM catalog_files WHERE captured>=? AND json_extract(selection,'$.kind')=? ORDER BY captured DESC LIMIT 1").get(cutoff,kind);
  return row?JSON.parse(row.selection):null;
 }
 request(id,range,{reuse=false}={}){
  const r=validReportRange(range), t=this.now(), job=idOf(id);
  return this.transaction(()=>{
   if(this.existing(job))return 'duplicate';
   this.db.prepare('INSERT INTO jobs VALUES(?,?,?,?,?,?,?)').run(job,r.from,r.to,t,'queued',null,t);
   if(reuse)this.db.prepare('INSERT INTO export_reuse_cache VALUES(?)').run(job);
   return 'queued';
  });
 }
 requestReport(id,selection,{reuse=false}={}){
  const spec=reportKey(selection), t=this.now(), job=idOf(id);
  return this.transaction(()=>{
   if(this.existing(job))return 'duplicate';
   this.db.prepare('INSERT INTO catalog_jobs VALUES(?,?,?,?,?,?)').run(job,spec,t,'queued',null,t);
   if(reuse)this.db.prepare('INSERT INTO export_reuse_cache VALUES(?)').run(job);
   return 'queued';
  });
 }
 queueHead(){
  return this.db.prepare(`SELECT id,created,table_key FROM (
    SELECT id,created,'jobs' AS table_key FROM jobs WHERE status='queued'
    UNION ALL SELECT id,created,'catalog_jobs' FROM catalog_jobs WHERE status='queued')
    ORDER BY created,LENGTH(id),id LIMIT 1`).get();
 }
 holdsWorker(){
  return Boolean(this.db.prepare(`SELECT id FROM jobs WHERE ${held}
   UNION ALL SELECT id FROM catalog_jobs WHERE ${held} LIMIT 1`).get());
 }
 claimSaved(id){
  const job=idOf(id);
  return this.transaction(()=>{
   if(this.holdsWorker()||!this.db.prepare('SELECT 1 FROM export_reuse_cache WHERE id=?').get(job))return false;
   const head=this.queueHead();if(head?.id!==job)return false;
   const table=head.table_key==='jobs'?'jobs':'catalog_jobs';
   return this.db.prepare(`UPDATE ${table} SET status='claimed',touched=? WHERE id=? AND status='queued'`).run(this.now(),job).changes===1;
  });
 }
 clearReuse(id){
  this.db.prepare('DELETE FROM export_reuse_cache WHERE id=?').run(idOf(id));
 }
 requeueFresh(id){
  const job=idOf(id);
  this.transaction(()=>{
   const table=this.db.prepare('SELECT 1 FROM catalog_jobs WHERE id=?').get(job)?'catalog_jobs':'jobs';
   const r=this.db.prepare(`UPDATE ${table} SET status='queued',touched=? WHERE id=? AND status='claimed'`).run(this.now(),job);
   if(r.changes!==1)throw new Error('job-not-held');
   this.clearReuse(job);
   this.batches.discardCompleted(job);
  });
 }
 claim(){
  const t=this.now();
  const job=this.transaction(()=>{
   for(const table of ['jobs','catalog_jobs']){
    const stale=this.db.prepare(`SELECT id,status FROM ${table} WHERE status IN ('claimed','prepared') AND touched<?`).all(t-3600000);
    for(const {id,status} of stale){
     // Browser reads and an unsent preparation are safe to recover. An
     // upload was possible only after the separate 'sending' checkpoint.
     const row=this.db.prepare(`INSERT INTO export_read_retries VALUES(?,1)
      ON CONFLICT(id) DO UPDATE SET retries=retries+1 RETURNING retries`).get(id);
     const next=row.retries<=2?'queued':'interrupted';
     if(status==='prepared'&&next==='queued')this.db.prepare('INSERT OR IGNORE INTO export_reuse_cache VALUES(?)').run(id);
     this.db.prepare(`UPDATE ${table} SET status=?,touched=? WHERE id=? AND status=?`).run(next,t,id,status);
    }
    this.db.prepare(`UPDATE ${table} SET status='uncertain', touched=? WHERE status='sending' AND touched<?`).run(t,t-3600000);
   }
   if(this.holdsWorker())return null;
   const q=this.queueHead();
   if(!q)return null;
   const table=q.table_key==='jobs'?'jobs':'catalog_jobs';
   const record=this.db.prepare(`UPDATE ${table} SET status='claimed', touched=? WHERE id=? AND status='queued' RETURNING *`).get(t,q.id);
   const selection=table==='jobs'?{range:{from:record.from_date,to:record.to_date}}:selectReport(JSON.parse(record.selection));
   const reuse=Boolean(this.db.prepare('SELECT 1 FROM export_reuse_cache WHERE id=?').get(q.id));
   const segment=selection.range?this.batches.ensure(q.id,selection.range):null;
   return {id:q.id,table,selection,segment,reuse};
  });
  if(!job)return null;
  const {id,table,selection,segment,reuse}=job, range=segment?.range??selection.range;
  const dates=range?{range,gregorian:{from:gregorian(range.from),to:gregorian(range.to)}}:{};
  const batch={...(segment?{segment:{index:segment.index,total:segment.total},requestedRange:selection.range}:{}),...(reuse?{reuseSaved:true}:{})};
  if(table==='jobs')return {id,...dates,...batch};
  return {id,...selection,source:reports[selection.kind].source,...dates,...batch};
 }
 resolvePerson(id,people){
  const job=this.db.prepare("SELECT selection,person FROM catalog_jobs WHERE id=? AND status='claimed'").get(idOf(id));
  if(job?.person)return JSON.parse(job.person);
  const selection=job&&selectReport(JSON.parse(job.selection));
  if(!selection||!reports[selection.kind].scopes.includes('person'))throw new Error('person-not-expected');
  const selected=selection.scope.person;
  const matches=people.filter(p=>{
   if(selected.id!==undefined)return p?.id===selected.id;
   try{return nameOf([p.first_name,p.last_name].filter(Boolean).join(' '))===selected.name;}
   catch{return false;}
  });
  if(matches.length!==1)throw new Error('person-not-uniquely-verified');
  const row=matches[0];
  const person=personIdentity({id:row.id,name:[row.first_name,row.last_name].filter(Boolean).join(' '),code:String(row.personnel_code??'').trim()});
  if(person.name!==selected.name||(selected.code!==undefined&&person.code!==selected.code))
   throw new Error('person-not-uniquely-verified');
  const saved=this.db.prepare("UPDATE catalog_jobs SET person=?,touched=? WHERE id=? AND status='claimed' AND person IS NULL")
   .run(JSON.stringify(person),this.now(),idOf(id));
  if(saved.changes!==1)throw new Error('person-not-held');
  return person;
 }
 catalogJob(id){
  const job=this.db.prepare("SELECT selection FROM catalog_jobs WHERE id=? AND status='claimed'").get(idOf(id));
  return job?selectReport(JSON.parse(job.selection)):null;
 }
 verifyReportManifest(id,proof){
  const job=this.db.prepare("SELECT * FROM catalog_jobs WHERE id=? AND status='claimed'").get(idOf(id));
  if(!job)throw new Error('catalog-job-not-held');
  const selection=JSON.parse(job.selection), segment=this.batches.active(idOf(id));
  if(segment)selection.range=validRange(segment.range);
  const doc=verifyCatalogProof(selection,job.person?JSON.parse(job.person):null,proof,
   {now:this.now(),gregorian,filePath:downloadPath});
  return {id:idOf(id),...doc};
 }
 savedPerson(id){
  const row=this.db.prepare("SELECT person FROM catalog_jobs WHERE id=? AND status='claimed'").get(idOf(id));
  return row?.person?JSON.parse(row.person):null;
 }
 savedRoster(id){
  const row=this.db.prepare("SELECT roster FROM jobs WHERE id=? AND status='claimed'").get(idOf(id));
  return row?.roster?JSON.parse(row.roster):null;
 }
 roster(id,people){
  const saved=this.savedRoster(id);
  if(saved)return saved;
  const safe=people.filter(p=>p.is_active===true).map(p=>({id:p.id,name:[p.first_name,p.last_name].filter(Boolean).join(' ')}));
  if(!safe.length||safe.length>150||new Set(safe.map(x=>x.id)).size!==safe.length||
   safe.some(x=>typeof x.id!=='string'||!/^[a-zA-Z\d_-]{1,100}$/.test(x.id)||!x.name||x.name.length>135))throw new Error('bad-active-roster');
  const result=this.db.prepare("UPDATE jobs SET roster=?, touched=? WHERE id=? AND status='claimed' AND roster IS NULL").run(JSON.stringify(safe),this.now(),idOf(id));
  if(result.changes!==1)throw new Error('job-not-claimable');
  return safe;
 }
 verifyManifest(id,proof){
  const job=this.db.prepare("SELECT * FROM jobs WHERE id=? AND status='claimed'").get(idOf(id));
  const range=this.batches.active(idOf(id))?.range??(job&&{from:job.from_date,to:job.to_date});
  if(!job?.roster||proof?.source!==ORIGIN||proof?.range?.from!==range.from||proof?.range?.to!==range.to||
   !Array.isArray(proof.entries)||!Number.isSafeInteger(proof.checkedAt)||Math.abs(this.now()-proof.checkedAt)>3600000)throw new Error('unverified-browser-proof');
  const roster=JSON.parse(job.roster);
  if(proof.entries.length!==roster.length)throw new Error('incomplete-vendor-files');
  const from=gregorian(range.from),to=gregorian(range.to);
  const seen=new Set(), paths=new Set(), required=new Map(roster.map(p=>[p.id,p]));
  const files=proof.entries.map((e,i)=>{
   const person=required.get(e.personId);
   if(!person||seen.has(e.personId)||e.visiblePerson!==person.name)throw new Error('vendor-person-mismatch');
   const url=new URL(e.reportUrl);
   if(url.origin+url.pathname!==ORIGIN||url.searchParams.get('from')!==from||url.searchParams.get('to')!==to||
      url.searchParams.get('person')!==person.id||!Array.isArray(e.dataDays)||
      (!e.dataDays.length&&e.tableEmpty!==true)||(e.dataDays.length&&e.tableEmpty===true))throw new Error('vendor-filter-mismatch');
   for(const day of e.dataDays){
    if(typeof day!=='string'||day<range.from||day>range.to)throw new Error('report-row-outside-range');
    periodDays(range.from,day);
   }
   seen.add(e.personId);
   for(const file of [e.pdf,e.xlsx]){
    if(!downloadPath(file)||paths.has(file))throw new Error('unexpected-download-path');
    paths.add(file);
   }
   const clean=person.name.normalize('NFKC').replace(/[^\p{L}\p{M}\p{N} _-]+/gu,'').trim().slice(0,85);
   return {label:String(i+1).padStart(3,'0')+' - '+(clean||'پرسنل'),personFolder:clean||'پرسنل',pdf:e.pdf,xlsx:e.xlsx};
  });
  return {id:idOf(id),range,captured:proof.checkedAt,files};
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
   this.batches.dropCached('attendance:'+ck,checked.captured);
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
 rememberReport(checked,bytes){
  const spec=selectReport(checked.spec), fmt=reports[spec.kind].format;
  if(checked.kind!==spec.kind||checked.format!==fmt||!Buffer.isBuffer(bytes)||bytes.length<64||
     bytes.length>ZIP_LIMIT||bytes.subarray(0,4).toString('hex')!=='504b0304')throw new Error('invalid-catalog-file');
  const selection=reportKey(spec), sha=digest(bytes), name=sha+'.'+fmt, id=idOf(checked.id);
  const path=resolve(this.location,name), temp=path+'.'+id+'.tmp';
  if(!existsSync(path)){
   writeFileSync(temp,bytes,{flag:'wx',mode:0o600,flush:true});renameSync(temp,path);
  }
  this.transaction(()=>{
   const x=this.db.prepare("UPDATE catalog_jobs SET status='prepared', touched=? WHERE id=? AND selection=? AND status='claimed'")
    .run(this.now(),id,selection);
   if(x.changes!==1)throw new Error('catalog-job-not-held');
   this.batches.dropCached('catalog:'+selection,checked.captured);
   this.db.prepare(`INSERT INTO catalog_files VALUES(?,?,?,?,?,?) ON CONFLICT(selection) DO UPDATE SET
    captured=excluded.captured,name=excluded.name,sha256=excluded.sha256,size=excluded.size,format=excluded.format
    WHERE excluded.captured>=catalog_files.captured`).run(selection,checked.captured,name,sha,bytes.length,fmt);
  });
  return {bytes,captured:checked.captured,format:fmt};
 }
 peekReport(spec){
  const s=selectReport(spec), fmt=reports[s.kind].format;
  const r=this.db.prepare('SELECT * FROM catalog_files WHERE selection=? AND captured>=?').get(reportKey(s),this.now()-7*86400000);
  return r&&r.format===fmt&&/^[0-9a-f]{64}$/.test(r.sha256)&&r.name===r.sha256+'.'+fmt?{...r}:null;
 }
 cachedReport(spec){
  const r=this.peekReport(spec);if(!r)return null;
  const path=resolve(this.location,r.name);
  if(!existsSync(path)||statSync(path).size!==r.size||r.size>ZIP_LIMIT)return null;
  const bytes=readFileSync(path);
  if(digest(bytes)!==r.sha256)return null;
  return {bytes,captured:r.captured,format:r.format};
 }
 async #readStored(r){
  if(!r||!Number.isSafeInteger(r.size)||r.size<64||r.size>ZIP_LIMIT)return null;
  let handle;
  try{
   handle=await open(resolve(this.location,r.name),constants.O_RDONLY|constants.O_NOFOLLOW);
   const stat=await handle.stat();
   if(!stat.isFile()||stat.size!==r.size)return null;
   const bytes=Buffer.alloc(r.size);
   for(let offset=0;offset<bytes.length;){
    const {bytesRead}=await handle.read(bytes,offset,bytes.length-offset,offset);
    if(!bytesRead)return null;
    offset+=bytesRead;
   }
   if((await handle.stat()).size!==r.size)return null;
   const sha=Buffer.from(await webcrypto.subtle.digest('SHA-256',bytes)).toString('hex');
   return sha===r.sha256?bytes:null;
  }catch(e){if(e.code==='ENOENT'||e.code==='ELOOP')return null;throw e;}
  finally{await handle?.close();}
 }
 async cachedAsync(range){
  const r=this.peek(range), bytes=await this.#readStored(r);
  return bytes?{bytes,captured:r.captured,count:r.people}:null;
 }
 async cachedReportAsync(spec){
  const r=this.peekReport(spec), bytes=await this.#readStored(r);
  return bytes?{bytes,captured:r.captured,format:r.format}:null;
 }
 hasCachedBatch(range){return this.batches.hasCached('attendance:'+key(range));}
 cachedBatch(range){return this.batches.cachedFor('attendance:'+key(range));}
 hasCachedReportBatch(spec){return this.batches.hasCached('catalog:'+reportKey(spec));}
 cachedReportBatch(spec){return this.batches.cachedFor('catalog:'+reportKey(spec));}
 batchSegment(id){return this.batches.active(idOf(id));}
 forceSingleSegment(id,range){
  const job=idOf(id);
  return this.transaction(()=>{
   if(!this.db.prepare("SELECT 1 FROM jobs WHERE id=? AND status='claimed'").get(job))throw new Error('job-not-held');
   return this.batches.ensure(job,range,{single:true});
  });
 }
 stageBatchPart(doc,order,bytes){
  const job=idOf(doc.id), segment=this.batchSegment(job);
  if(!segment)throw new Error('report-part-not-held');
  return this.batches.stage(job,segment.index,order,doc.format??'zip',bytes);
 }
 commitBatchSegment(doc,attachments){
  const id=idOf(doc.id);
  return this.transaction(()=>{
   const catalog=this.db.prepare("SELECT selection FROM catalog_jobs WHERE id=? AND status='claimed'").get(id);
   const attendance=this.db.prepare("SELECT from_date,to_date FROM jobs WHERE id=? AND status='claimed'").get(id);
   if(!catalog&&!attendance)throw new Error('report-not-held');
   const table=catalog?'catalog_jobs':'jobs';
   const cacheKey=catalog?'catalog:'+catalog.selection:'attendance:'+key({from:attendance.from_date,to:attendance.to_date});
   const result=this.batches.commit(id,catalog?doc.spec.range:doc.range,doc.captured,attachments,cacheKey);
   const state=result.complete?'prepared':'queued';
   this.db.prepare('DELETE FROM export_read_retries WHERE id=?').run(id);
   const r=this.db.prepare(`UPDATE ${table} SET status=?,touched=? WHERE id=? AND status='claimed'`).run(state,this.now(),id);
   if(r.changes!==1)throw new Error('report-not-held');
   return result;
  });
 }
 mark(id,from,to){
  const transitions={claimed:['failed','prepared'],prepared:['sending','failed'],sending:['sent','uncertain']};
  if(!transitions[from]?.includes(to))throw new Error('invalid-transition');
  const job=idOf(id);
  const table=this.db.prepare('SELECT id FROM catalog_jobs WHERE id=?').get(job)?'catalog_jobs':'jobs';
  const r=this.db.prepare(`UPDATE ${table} SET status=?, touched=? WHERE id=? AND status=?`).run(to,this.now(),job,from);
  if(r.changes!==1)throw new Error('transition-failed');
 }
 close(){this.db.close();}
}
export {ORIGIN as ORIGINAL_Finto_URL};
