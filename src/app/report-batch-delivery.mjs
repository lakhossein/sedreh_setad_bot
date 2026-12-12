import {crc32} from 'node:zlib';
import {FILE_LIMIT} from '../adapters/finto/export-batches.mjs';
import {snapshotTime,stamp} from '../domain/report-range.mjs';

const diskDate=s=>s.replaceAll('/','-');
const span=r=>r.from+' تا '+r.to;
const dateName=r=>diskDate(r.from)+'_'+diskDate(r.to);

// ZIP STORE keeps the exact original segment byte streams. Each inner file is
// already verified; no vendor Excel or PDF is modified or generated here.
function zipStored(files){
 let offset=0;
 const local=[], central=[];
 for(const {name,bytes} of files){
  const path=Buffer.from(name,'ascii'), crc=crc32(bytes);
  const h=Buffer.alloc(30), c=Buffer.alloc(46);
  h.writeUInt32LE(0x04034b50);h.writeUInt16LE(20,4);h.writeUInt16LE(33,12);
  h.writeUInt32LE(crc,14);h.writeUInt32LE(bytes.length,18);h.writeUInt32LE(bytes.length,22);h.writeUInt16LE(path.length,26);
  c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(33,14);
  c.writeUInt32LE(crc,16);c.writeUInt32LE(bytes.length,20);c.writeUInt32LE(bytes.length,24);c.writeUInt16LE(path.length,28);
  c.writeUInt32LE(offset,42);offset+=h.length+path.length+bytes.length;
  local.push(h,path,bytes);central.push(c,path);
 }
 const end=Buffer.alloc(22);
 end.writeUInt32LE(0x06054b50);end.writeUInt16LE(files.length,8);end.writeUInt16LE(files.length,10);
 end.writeUInt32LE(central.reduce((n,x)=>n+x.length,0),12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...local,...central,end]);
}

export async function verifyBatch(batch,storage){
 if(!batch?.parts?.length)return false;
 try{for(const item of batch.parts)await storage.read(item);return true;}
 catch{return false;}
}
export async function sendBatch({batch,storage,bale,owner,id,title,maxBytes=FILE_LIMIT,alreadyVerified=false}){
 const files=batch.parts.map((part,i)=>({...part,name:'finto-part-'+String(i+1).padStart(3,'0')+'-'+dateName(part.range)+'.'+part.format}));
 if(!files.length||files.some(p=>p.size>maxBytes))throw new Error('report-size-limit');
 const total=22+files.reduce((n,part)=>n+76+2*Buffer.byteLength(part.name)+part.size,0);
 const header=title+'\nبازهٔ درخواست: '+span(batch.range)+'\nشمارهٔ پیگیری: '+id;
 const send=async (i,bytes,name,format,caption)=>{
  const mime=format==='zip'?'application/zip':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  storage.beginSend(String(id),i);
  const result=await bale.document(owner,bytes,name,caption,mime);
  storage.confirmSend(String(id),i,result?.message_id);
 };
 if(files.length>1&&total<=maxBytes){
  const archive=zipStored(await Promise.all(files.map(async part=>({name:part.name,bytes:await storage.read(part)}))));
  await send(1,archive,'finto-parts-'+dateName(batch.range)+'.zip','zip',
   header+'\nهمهٔ '+files.length+' فایل رسمی در یک ZIP؛ با بازه‌های جداگانه.\n'+
   (batch.latestCapture&&batch.latestCapture!==batch.captured?
    'زمان دریافت بخش‌ها: '+stamp(batch.captured)+' تا '+stamp(batch.latestCapture):snapshotTime(batch.captured)));
 }else {
  // Check the entire set before the first send; in multipart mode keep only
  // one attachment in memory and persist each acknowledged delivery.
  if(!alreadyVerified)for(const file of files)await storage.read(file);
  for(let i=0;i<files.length;i++){
   const file=files[i];
   await send(i+1,await storage.read(file),file.name,file.format,
    header+'\nقسمت '+(i+1)+' از '+files.length+' | '+span(file.range)+'\n'+snapshotTime(file.captured));
  }
 }
}
