// Internal protocol only. No native write adapter or runtime/CLI invokes this module.
// A future vetted adapter must observe this exact request through authorized controls,
// verify again immediately before its single click, and never retry an ambiguous click.
export async function processExplicitLeaveDecision({store,owner,adapter,allowMutation=false}){
 if(allowMutation!==true||!store?.decisionAllowed(owner)||
    typeof adapter?.observe!=='function'||typeof adapter?.apply!=='function')return {status:'disabled'};
 const job=store.claim(owner);
 if(!job)return {status:'idle'};
 const context=Object.freeze({id:job.item.id,owner,action:job.action,type:job.item.type,
  person:Object.freeze({...job.item.person}),from:job.item.from,to:job.item.to,
  binding:job.item.binding,expectedRevision:job.item.revision,approvalId:job.id,expires:job.expires});
 let prior;
 try{prior=await adapter.observe(context);}catch{}
 if(!store.authorize(owner,job.id,prior))return store.job(owner,job.id);
 // A durable "applying" checkpoint exists before the first and only possible click.
 // A rejection, thrown error, or process death must not trigger a second apply().
 try{await adapter.apply(context);}catch{/* uncertain: inspect without retrying */}
 let after;
 try{after=await adapter.observe(context);}catch{}
 store.settle(owner,job.id,after);
 return store.job(owner,job.id);
}

export async function reconcileExplicitLeaveDecision({store,owner,id,observe}){
 if(typeof observe!=='function'||!store?.decisionAllowed(owner))return {status:'disabled'};
 const job=store.job(owner,id);
 if(!job||job.status!=='uncertain')return job??{status:'missing'};
 let proof;
 try{
  proof=await observe(Object.freeze({id:job.item.id,owner,action:job.action,type:job.item.type,
   person:Object.freeze({...job.item.person}),from:job.item.from,to:job.item.to,
   binding:job.item.binding,expectedRevision:job.item.revision,approvalId:job.id}));
 }catch{}
 store.settle(owner,id,proof);
 return store.job(owner,id);
}
