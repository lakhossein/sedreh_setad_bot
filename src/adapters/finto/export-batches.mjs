import {createHash,randomUUID,webcrypto} from 'node:crypto';
import {constants,existsSync,writeFileSync,renameSync} from 'node:fs';
import {open} from 'node:fs/promises';
import {resolve} from 'node:path';
import {splitReportRange} from '../../domain/report-range.mjs';

export const FILE_LIMIT=44_000_000;
const WEEK=7*86400000;
const HASH=/^[0-9a-f]{64}$/;

export class ExportBatches {
 constructor(db,location,now) {
  this.db=db;this.location=location;this.now=now;
  db.exec(`
   CREATE TABLE IF NOT EXISTS export_segments (
    id TEXT NOT NULL, ordinal INTEGER NOT NULL, total INTEGER NOT NULL, from_date TEXT NOT NULL,
    to_date TEXT NOT NULL, captured INTEGER, attachments TEXT, PRIMARY KEY (id,ordinal));
   CREATE TABLE IF NOT EXISTS export_batch_cache (
    key TEXT PRIMARY KEY, id TEXT NOT NULL, captured INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS export_delivery_receipts (
    id TEXT NOT NULL, part INTEGER NOT NULL, status TEXT NOT NULL, message_id INTEGER,
    PRIMARY KEY (id,part));
  `);
 }
 ensure(id,range,{single=false}={}){
  if(!this.db.prepare('SELECT 1 FROM export_segments WHERE id=? LIMIT 1').get(id)){
   const plan=splitReportRange(range);
   if(!single&&plan.length===1)return null;
   const put=this.db.prepare('INSERT INTO export_segments(id,ordinal,total,from_date,to_date) VALUES(?,?,?,?,?)');
   plan.forEach((r,i)=>put.run(id,i+1,plan.length,r.from,r.to));
  }
  return this.active(id);
 }
 active(id){
  const row=this.db.prepare('SELECT * FROM export_segments WHERE id=? AND attachments IS NULL ORDER BY ordinal LIMIT 1').get(id);
  return row?{index:row.ordinal,total:row.total,range:{from:row.from_date,to:row.to_date}}:null;
 }
 stage(id,index,part,format,bytes){
  if(!['zip','xlsx'].includes(format)||!Buffer.isBuffer(bytes)||bytes.length<64||
     bytes.length>FILE_LIMIT||bytes.subarray(0,4).toString('hex')!=='504b0304')throw new Error('invalid-official-part');
  const sha=createHash('sha256').update(bytes).digest('hex');
  const path=resolve(this.location,'batch-'+sha+'.'+format);
  const temp=path+'.'+id+'.'+index+'.'+part+'.'+randomUUID()+'.tmp';
  if(!existsSync(path)){
   writeFileSync(temp,bytes,{flag:'wx',mode:0o600,flush:true});renameSync(temp,path);
  }
  return {sha,format,size:bytes.length};
 }
 commit(id,range,captured,attachments,cacheKey){
  const segment=this.active(id);
  if(!segment||segment.range.from!==range.from||segment.range.to!==range.to||
     !attachments.length||attachments.some(a=>!HASH.test(a.sha)))throw new Error('unexpected-report-part');
  const row=this.db.prepare('UPDATE export_segments SET captured=?,attachments=? WHERE id=? AND ordinal=? AND attachments IS NULL')
   .run(captured,JSON.stringify(attachments),id,segment.index);
  if(row.changes!==1)throw new Error('report-part-unverified');
  if(segment.index!==segment.total)return {complete:false,index:segment.index,total:segment.total};
  const result=this.forJob(id);
  if(!result)throw new Error('incomplete-report');
  this.db.prepare(`INSERT INTO export_batch_cache(key,id,captured) VALUES(?,?,?)
   ON CONFLICT(key) DO UPDATE SET id=excluded.id,captured=excluded.captured WHERE excluded.captured>=export_batch_cache.captured`)
   .run(cacheKey,id,result.captured);
  return {complete:true,index:segment.index,total:segment.total,result};
 }
 cachedFor(key){
  const row=this.db.prepare('SELECT id FROM export_batch_cache WHERE key=? AND captured>=?').get(key,this.now()-WEEK);
  return row?this.forJob(row.id):null;
 }
 hasCached(key){
  return Boolean(this.db.prepare('SELECT 1 FROM export_batch_cache WHERE key=? AND captured>=?').get(key,this.now()-WEEK));
 }
 discardCompleted(id){
  if(!this.db.prepare('SELECT 1 FROM export_segments WHERE id=? AND attachments IS NOT NULL LIMIT 1').get(id)||
     this.active(id))return false;
  this.db.prepare('DELETE FROM export_batch_cache WHERE id=?').run(id);
  this.db.prepare('DELETE FROM export_segments WHERE id=?').run(id);
  return true;
 }
 dropCached(key,olderThan){
  this.db.prepare('DELETE FROM export_batch_cache WHERE key=? AND captured<=?').run(key,olderThan);
 }
 forJob(id){
  const rows=this.db.prepare('SELECT * FROM export_segments WHERE id=? ORDER BY ordinal').all(id);
  if(!rows.length||rows.length!==rows[0].total||rows.some((r,i)=>r.ordinal!==i+1||
    r.total!==rows.length||!Number.isSafeInteger(r.captured)||!r.attachments))return null;
  const parts=rows.flatMap(r=>JSON.parse(r.attachments).map(item=>({
   ...item,captured:r.captured,segment:r.ordinal,range:{from:r.from_date,to:r.to_date},
  })));
  return {parts,captured:Math.min(...rows.map(r=>r.captured)),latestCapture:Math.max(...rows.map(r=>r.captured)),segments:rows.length,
   range:{from:rows[0].from_date,to:rows.at(-1).to_date}};
 }
 async read(part){
  if(!HASH.test(part.sha)||!['zip','xlsx'].includes(part.format)||
     !Number.isSafeInteger(part.size)||part.size<64||part.size>FILE_LIMIT)throw new Error('invalid-part-metadata');
  let fd;
  try{
   fd=await open(resolve(this.location,'batch-'+part.sha+'.'+part.format),constants.O_RDONLY|constants.O_NOFOLLOW);
   const stat=await fd.stat();
   if(!stat.isFile()||stat.size!==part.size)throw new Error('invalid-part-file');
   const data=Buffer.alloc(part.size);
   for(let offset=0;offset<data.length;){
    const {bytesRead}=await fd.read(data,offset,data.length-offset,offset);
    if(!bytesRead)throw new Error('incomplete-part');
    offset+=bytesRead;
   }
   const hash=Buffer.from(await webcrypto.subtle.digest('SHA-256',data)).toString('hex');
   if(hash!==part.sha||(await fd.stat()).size!==part.size)throw new Error('wrong-part');
   return data;
  }finally{await fd?.close();}
 }
 beginSend(id,part){
  const r=this.db.prepare("INSERT OR IGNORE INTO export_delivery_receipts VALUES(?,?,'sending',NULL)").run(id,part);
  if(r.changes!==1)throw new Error('duplicate-or-unconfirmed-part');
 }
 confirmSend(id,part,messageId){
  if(!Number.isSafeInteger(messageId)||messageId<1)throw new Error('unconfirmed-part');
  const r=this.db.prepare("UPDATE export_delivery_receipts SET status='sent',message_id=? WHERE id=? AND part=? AND status='sending'").run(messageId,id,part);
  if(r.changes!==1)throw new Error('unconfirmed-part');
 }
}
