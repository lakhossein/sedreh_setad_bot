import {readFileSync} from 'node:fs';
import {Finto} from '../../adapters/finto/client.mjs';
import {Bale} from '../../adapters/bale/client.mjs';
import {snapshotTime} from '../../domain/report-range.mjs';
import {titleForReport,documentForReport} from '../../domain/report-catalog.mjs';
import {OriginalExports} from '../../adapters/finto/original-exports.mjs';
import {reportWorker} from '../../runtime/locations.mjs';
import {runJsonWorker} from '../../runtime/json-worker.mjs';
import {isEntryPoint} from '../../runtime/entrypoint.mjs';
import {lockState} from '../../runtime/state-guard.mjs';
import {sendBatch,verifyBatch} from '../../app/report-batch-delivery.mjs';

// If a complete attendance round exceeds the archive cap, divide whole
// personnel pairs, keeping both original formats together. Any unverifiable
// individual part aborts the entire set before delivery.
async function* packAttendanceParts(doc,pack,env){
  if(doc.files.length<2){yield await pack(doc,env);return;}
  const middle=Math.floor(doc.files.length/2);
  for(const files of [doc.files.slice(0,middle),doc.files.slice(middle)]){
    const subset={...doc,files};
    let bytes;
    try{bytes=await pack(subset,env);}
    catch(e){if(files.length<2)throw e;yield* packAttendanceParts(subset,pack,env);continue;}
    yield bytes;
  }
}

export async function run({env=process.env,args=process.argv.slice(2),io=console,
  read=()=>readFileSync(0,'utf8'),fintoFor=token=>new Finto(token),baleFor=token=>new Bale(token),
  now=Date.now,
  pack=(doc,env)=>runJsonWorker('/usr/bin/python3',reportWorker('pack-original.py'),doc,
    {maxBytes:45_000_000,timeoutMs:65_000,env}),
}={}) {
  let db, writeLock;
  const [cmd,id]=args;
  try{
    if(!env.STATE_DIR||!/^[1-9]\d{1,19}$/.test(env.BALE_OWNER_ID??''))throw new Error('missing-config');
    writeLock=lockState(env.STATE_DIR,{create:true});
    db=new OriginalExports(env.STATE_DIR,{now});
    if(cmd==='claim'){
      const job=db.claim();
      if(!job)io.log('null');
      else{
        if(job.reuseSaved){
          const range=job.requestedRange??job.range;
          const spec=job.kind?{kind:job.kind,...(range?{range}:job.month?{month:job.month}:{year:job.year}),
            ...(job.scope?{scope:job.scope}:{})}:null;
          let cached, batch;
          try{
            batch=spec?db.cachedReportBatch(spec):db.cachedBatch(range);
            if(batch&&!await verifyBatch(batch,db.batches))batch=null;
            if(!batch)cached=spec?await db.cachedReportAsync(spec):await db.cachedAsync(range);
          }catch{/* unreadable cache is evaluated as a fresh official report */}
          if(batch||cached){
            db.mark(job.id,'claimed','prepared');
            db.mark(job.id,'prepared','sending');
            try{
              const bale=baleFor(env.BALE_TOKEN), owner=env.BALE_OWNER_ID;
              const title=spec?titleForReport(spec):'فایل‌های اصلی تردد فینتو | PDF و Excel';
              if(batch)await sendBatch({batch,storage:db.batches,bale,owner,id:job.id,title,alreadyVerified:true});
              else {
                const caption=title+'\nشمارهٔ پیگیری: '+job.id+'\n'+snapshotTime(cached.captured);
                let response;
                if(spec){
                  const {name,mime}=documentForReport(spec);
                  response=await bale.document(owner,cached.bytes,name,caption,mime);
                }else response=await bale.archive(owner,cached.bytes,range,caption);
                if(!Number.isSafeInteger(response?.message_id)||response.message_id<1)throw new Error('unconfirmed');
              }
              db.mark(job.id,'sending','sent');
              io.log('null');
              return 0;
            }catch{db.mark(job.id,'sending','uncertain');io.error('Cached report delivery unconfirmed; no automatic retry.');return 2;}
          }
          if(db.batches.forJob(job.id)){
            // A recovered preparation lost a cached part before any send.
            // Regenerate its verified windows, not one oversize vendor query.
            db.requeueFresh(job.id);
            io.log('null');
            return 0;
          }
          db.clearReuse(job.id);
          delete job.reuseSaved;
        }
        try{
          if(!job.kind){
            const people=db.savedRoster(job.id)??db.roster(job.id,await fintoFor(env.FINTO_TOKEN).persons(true));
            io.log(JSON.stringify({...job,people}));
          }else if(['vacation-details','project-report'].includes(job.kind)){
            const person=db.savedPerson(job.id)??db.resolvePerson(job.id,await fintoFor(env.FINTO_TOKEN).persons(false));
            io.log(JSON.stringify({...job,scope:{...job.scope,person}}));
          }else io.log(JSON.stringify(job));
        }catch{
          db.mark(job.id,'claimed','failed');
          await baleFor(env.BALE_TOKEN).send(env.BALE_OWNER_ID,'پرسنلِ لازم برای درخواست '+job.id+' به‌طور قطعی پیدا نشد. فایل ارسال نشد.');
          throw new Error('roster-unverified');
        }
      }
    }else if(cmd==='submit'){
      const proof=JSON.parse(read()), catalog=db.catalogJob(id);
      const doc=catalog?db.verifyReportManifest(id,proof):db.verifyManifest(id,proof);
      let bytes, segment=db.batchSegment(id);
      try{bytes=await pack(doc,env);}
      catch(e){
        if(catalog||doc.files.length<2)throw e;
        segment=segment??db.forceSingleSegment(id,doc.range);
      }
      if(segment){
        const attachments=[];
        if(bytes)attachments.push(db.stageBatchPart(doc,1,bytes));
        else for await(const part of packAttendanceParts(doc,pack,env))attachments.push(db.stageBatchPart(doc,attachments.length+1,part));
        const checkpoint=db.commitBatchSegment(doc,attachments);
        if(!checkpoint.complete){
          io.log('Verified segment '+checkpoint.index+' of '+checkpoint.total+'; remaining segments queued. No incomplete report sent.');
          return 0;
        }
        db.mark(id,'prepared','sending');
        try{
          await sendBatch({batch:checkpoint.result,storage:db.batches,bale:baleFor(env.BALE_TOKEN),
            owner:env.BALE_OWNER_ID,id,title:catalog?titleForReport(catalog):'فایل‌های اصلی تردد فینتو | PDF و Excel'});
          db.mark(id,'sending','sent');
          io.log('Complete official report delivered. Attachments verified.');
        }catch{db.mark(id,'sending','uncertain');io.error('Delivery unconfirmed; no automatic retry.');return 2;}
        return 0;
      }
      const stored=catalog?db.rememberReport(doc,bytes):db.remember(doc,bytes), b=baleFor(env.BALE_TOKEN);
      db.mark(id,'prepared','sending');
      try{
        const tail='\nشمارهٔ پیگیری: '+id+'\n'+snapshotTime(stored.captured);
        let r;
        if(catalog){
          const {name,mime}=documentForReport(catalog);
          r=await b.document(env.BALE_OWNER_ID,stored.bytes,name,titleForReport(catalog)+tail,mime);
        }else r=await b.archive(env.BALE_OWNER_ID,stored.bytes,doc.range,'خروجی‌های اصلی فینتو | Excel و PDF'+tail);
        if(!Number.isSafeInteger(r?.message_id)||r.message_id<1)throw new Error('unconfirmed');
        db.mark(id,'sending','sent');
        io.log(catalog?'Official Finto report delivered.':'Official vendor archive delivered. Number of employees: '+stored.count);
      }catch{db.mark(id,'sending','uncertain');io.error('Delivery unconfirmed; original file saved and no automatic retry.');return 2;}
    }else if(cmd==='fail'){
      db.mark(id,'claimed','failed');
      await baleFor(env.BALE_TOKEN).send(env.BALE_OWNER_ID,'دانلود خروجی اصلی فینتو برای درخواست '+id+' کامل نشد و فایل ناقص یا بازسازی‌شده نفرستادم.');
      io.log('Original export stopped without fabricated files.');
    }else throw new Error('bad-command');
  }catch{io.error('Original export blocked. Do not invent or substitute reports.');return 1;}
  finally{try{db?.close();}finally{writeLock?.release();}}
  return 0;
}

export function main(){
  process.umask(0o077);
  return run();
}
if(isEntryPoint(import.meta.url))process.exitCode=await main();
