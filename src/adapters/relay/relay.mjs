// Private on-machine relay. This module does not call an LLM or expose a network endpoint.
import { mkdirSync, writeFileSync, readFileSync, readdirSync, renameSync, unlinkSync, statSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import {heading} from '../../domain/format.mjs';
const ID=/^[1-9]\d{0,15}$/;
const CHANNEL=/^[1-9]\d{1,19}$/;
const short=/^.{1,3000}$/su;
const MAX_OPEN=30, MAX_AGE=24*60*60_000;
const base=id=>id+'.json';
function validate(id, owner){
 if(!ID.test(String(id))||!CHANNEL.test(owner))throw new Error('invalid-identity');
}
export class Relay {
 constructor(state,owner, now=()=>Date.now(), owners=[owner]) {
  if(!CHANNEL.test(owner)||owners.some(o=>!CHANNEL.test(o))||!owners.includes(owner))throw new Error('invalid-owner');
  this.owner=owner;this.owners=owners;this.now=now;
  this.root=resolve(state,'relay');
  for(const kind of ['','pending','claimed','closed']){
   const path=resolve(this.root,kind);
   mkdirSync(path,{recursive:true,mode:0o700});
   const info=statSync(path);
   if((info.mode&0o077)!==0)throw new Error('relay must be private');
  }
 }
 file(kind,id){validate(id,this.owner);return resolve(this.root,kind,base(id));}
 items(kind){return readdirSync(resolve(this.root,kind)).filter(x=>/^[1-9]\d{0,15}\.json$/.test(x));}
 enqueue(id,text){
  const value=text.trim();
  validate(id,this.owner);
  if(!short.test(value)||Buffer.byteLength(value)>10000)return 'too-long';
  if(['pending','claimed','closed'].some(k=>existsSync(this.file(k,id))))return 'duplicate';
  if(this.items('pending').length+this.items('claimed').length>=MAX_OPEN)return 'full';
  const file=this.file('pending',id);
  const temporary=file+'.tmp';
  writeFileSync(temporary,JSON.stringify({id:String(id),channel:'bale',owner:this.owner,created:this.now(),text:value}),{flag:'wx',mode:0o600,flush:true});
  renameSync(temporary,file);
  return 'queued';
 }
 claim(){
  for(const file of this.items('pending').sort((a,b)=>Number(a.split('.')[0])-Number(b.split('.')[0]))) {
   const id=file.split('.')[0];
   let value;
   try{
    renameSync(this.file('pending',id),this.file('claimed',id));
    value=this.readClaim(id);
   }catch(e){if(e.code==='ENOENT')continue;throw e;}
   if(this.now()-value.created>MAX_AGE){this.close(id,'expired');continue;}
   return value;
  }
  return null;
 }
 readClaim(id){
  const obj=JSON.parse(readFileSync(this.file('claimed',id),'utf8'));
  if(obj.id!==String(id)||!this.owners.includes(obj.owner)||obj.channel!=='bale'||
     !Number.isFinite(obj.created)||typeof obj.text!=='string'||!short.test(obj.text)) throw new Error('invalid-job');
  return obj;
 }
 close(id,status){
  if(!['sending','sent','uncertain','expired','withheld'].includes(status))throw new Error('bad-status');
  const output=this.file('closed',id), temp=output+'.tmp';
  writeFileSync(temp,JSON.stringify({id:String(id),status,when:this.now()}),{mode:0o600,flush:true});
  renameSync(temp,output);
  try{unlinkSync(this.file('claimed',id));}catch(e){if(e.code!=='ENOENT')throw e;}
 }
 async reply(id,answer,client){
  if(typeof answer!=='string'||!answer.trim()||answer.length>3300)throw new Error('bad-answer');
  const job=this.readClaim(id);
  // Persist and erase original request before the one external send. No automatic retries.
  writeFileSync(this.file('closed',id),JSON.stringify({id:String(id),status:'sending',when:this.now()}),{flag:'wx',mode:0o600,flush:true});
  unlinkSync(this.file('claimed',id));
  try{
   const result=await client.send(job.owner,heading('پاسخ به درخواست '+id)+'\n\n'+answer.trim());
   if(!Number.isSafeInteger(result?.message_id))throw new Error('not-confirmed');
   this.close(id,'sent');
   return 'sent';
  }catch{
   this.close(id,'uncertain');
   return 'uncertain';
  }
 }
}
