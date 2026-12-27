import { createHash } from 'node:crypto';
import { existsSync,mkdirSync,readFileSync,writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { stamp } from '../../domain/report-range.mjs';
const signature=Buffer.from('89504e470d0a1a0a','hex');
// Font/layout changes need a new key even when the captured data did not change.
const rendererRevision='vazirmatn-1\0';
export function visualProvider(state,cache,render) {
 const folder=resolve(state,'report-cards');
 mkdirSync(folder,{recursive:true,mode:0o700});
 const pending=new Map();
 function payload(k){
  if(!['recent','leave'].includes(k))return null;
  const row=k==='leave'?cache.leave():cache.approval();
  const count=k==='leave'?row?.data?.count:row?.data?.confirmed_count;
  if(!Number.isSafeInteger(count)||count<0||count>999999||!Number.isSafeInteger(row?.captured))return null;
  return {kind:k==='leave'?'leave':'attendance',as_of:stamp(row.captured),count};
 }
 function object(k){
  const data=payload(k);
  if(!data)return null;
  const id=createHash('sha256').update(rendererRevision).update(JSON.stringify(data)).digest('hex').slice(0,24);
  return {id,data};
 }
 function valid(bytes){
  return Buffer.isBuffer(bytes)&&bytes.length>=40&&bytes.length<=300000&&bytes.subarray(0,8).equals(signature);
 }
 async function get(k){
  const card=object(k);if(!card)return null;
  const file=resolve(folder,card.id+'.png');
  if(existsSync(file)){
   const bytes=readFileSync(file);
   if(valid(bytes))return {bytes,...card};
  }
  if(pending.has(card.id))return pending.get(card.id);
  const job=(async()=>{
   const bytes=await render(card.data);
   if(!valid(bytes))throw new Error('invalid-png');
   writeFileSync(file,bytes,{mode:0o600,flush:true});
   return {bytes,...card};
  })().finally(()=>pending.delete(card.id));
  pending.set(card.id,job);
  return job;
 }
 return {available:k=>Boolean(object(k)),get,prewarm:()=>Promise.allSettled(['recent','leave'].filter(k=>object(k)).map(get))};
}
