import {performance} from 'node:perf_hooks';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {makeApp} from '../app/router.mjs';
import {LeaveDecisionStore} from '../adapters/storage/leave-decision-store.mjs';
import {isEntryPoint} from '../runtime/entrypoint.mjs';
import {stats,DEADLINE_MS} from './response-performance.mjs';

const at=Date.parse('2026-12-12T14:30:00Z');
const steps=[
 ['فهرست مرخصی‌های معلق','open'],
 ['صفحهٔ بعدِ فهرست مرخصی','page'],
 ['جزئیات مرخصی','details'],
 ['تأیید نهایی مرخصی: نمایش تأییدیه','approve'],
 ['رد نهایی مرخصی: نمایش تأییدیه','reject'],
 ['انصراف از تصمیم مرخصی','cancel'],
 ['ثبت تصمیم تأیید مرخصی','submit'],
 ['ردِ دکمهٔ تأیید منقضی یا مصرف‌شده','invalid'],
 ['پیگیری تصمیم‌های مرخصی','history'],
];
function stubSource(){
 return {
  config:async()=>[{category_enName:'vacation',category_name:'مرخصی',category_items:[
   {enName:'hourly-leave',fa_name:'مرخصی ساعتی',configs:[{enName:'hourly-leave',fa_name:'مرخصی ساعتی',is_active:true}]},
  ]}],
  persons:async()=>[{id:'person-fixture',personnel_code:'001',first_name:'نمونه',last_name:'پرسنل'}],
  groups:async()=>[{id:'group-fixture'}],
  requests:async()=>Array.from({length:9},(_,i)=>({id:'leave-fixture-'+i,title:'مرخصی ساعتی',status:'0',disable:false,work_flow:[],
   person:{id:'person-fixture',personnel_code:'001'},from_date:'1405/09/21 10:00',to_date:'1405/09/21 11:00'})),
 };
}
export async function benchmarkLeaveDecision({samples=25}={}){
 if(!Number.isInteger(samples)||samples<1||samples>100)throw new Error('bad-leave-sample-count');
 const dir=mkdtempSync(join(tmpdir(),'leave-bench-')), owner='99';
 let store;
 const measurements=[];
 let edits=0,acks=0,queries=0,queued=0;
 try{
  store=new LeaveDecisionStore(dir,{owner,enableDecisions:true,now:()=>at});
  await store.refresh(stubSource());
  let keyboard;
  const app=makeApp({owner,now:()=>at,leaveDecisions:store,bale:{
   answer:async()=>{acks++;},
   send:async(_owner,text,kb)=>{edits++;keyboard=kb;return {message_id:10};},
   edit:async(_owner,mid,text,kb)=>{edits++;keyboard=kb;return {message_id:mid};},
  }, finto:new Proxy({}, {get(){queries++;throw new Error('A decision callback cannot read live Finto.');}})});
  const press=(data,id)=>app.callback({id:'benchmark',data,from:{id:99},message:{chat:{id:99,type:'private'},message_id:5}},id);
  const byText=(text)=>keyboard.inline_keyboard.flat().find(x=>x.text===text)?.callback_data;
  const first=()=>keyboard.inline_keyboard[0][0].callback_data;
  let id=100;
  for(const [name,step] of steps){
   const xs=[];
   for(let i=0;i<samples;i++){
    id++;
    let data;
    if(['page','details','approve','reject','cancel','submit'].includes(step))await press('v4:pending-leave',id);
    if(['approve','reject','cancel','submit'].includes(step))await press(first(),id);
    if(['cancel','submit'].includes(step))await press(byText('بررسی برای تأیید'),id);
    switch(step){
     case 'open':data='v4:pending-leave';break;
     case 'history':data='v4:leave-history';break;
     case 'page':data=byText('صفحهٔ بعد');break;
     case 'details':case 'submit':data=first();break;
     case 'approve':data=byText('بررسی برای تأیید');break;
     case 'reject':data=byText('بررسی برای رد');break;
     case 'cancel':data=byText('انصراف');break;
     case 'invalid':data='v4:lc:'+'a'.repeat(24);break;
    }
    if(!data)throw new Error('Missing benchmark callback');
    const receipt=edits,toast=acks,t=performance.now();
    await press(data,id);
    xs.push(performance.now()-t);
    if(edits!==receipt+1||acks!==toast+1)throw new Error('Instant path did not return one view and toast');
    if(step==='submit'){
     const claimed=store.claim(owner);
     if(!claimed||Number(claimed.id)!==id||claimed.action!=='approve')throw new Error('Consent was not durably queued');
     queued++;
     if(store.authorize(owner,claimed.id,undefined)!==false)throw new Error('Benchmark must never reach mutation');
    }
   }
   measurements.push({route:name,...stats(xs)});
  }
  if(queries||queued!==samples)throw new Error('Unexpected benchmark work');
  return {pass:measurements.every(m=>m.pass),deadline_ms:DEADLINE_MS,
   offline_only:true,measurements:measurements.sort((a,b)=>b.max-a.max),checks:{queries,queued}};
 }finally{store?.close();rmSync(dir,{recursive:true,force:true});}
}

if(isEntryPoint(import.meta.url)){
 try{
  const result=await benchmarkLeaveDecision({samples:Number(process.argv[2]??25)});
  console.log(JSON.stringify(result,null,2));if(!result.pass)process.exitCode=1;
 }catch{console.error('Offline leave decision benchmark failed; no release pass.');process.exitCode=1;}
}
