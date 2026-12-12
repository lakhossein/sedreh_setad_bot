import {readFileSync} from 'node:fs';
import {Finto} from '../../adapters/finto/client.mjs';
import {Bale} from '../../adapters/bale/client.mjs';
import {snapshotTime} from '../../domain/report-range.mjs';
import {titleForReport,documentForReport} from '../../domain/report-catalog.mjs';
import {OriginalExports} from '../../adapters/finto/original-exports.mjs';
import {reportWorker} from '../../runtime/locations.mjs';
import {runJsonWorker} from '../../runtime/json-worker.mjs';
import {isEntryPoint} from '../../runtime/entrypoint.mjs';

export async function run({env=process.env,args=process.argv.slice(2),io=console,
  read=()=>readFileSync(0,'utf8'),fintoFor=token=>new Finto(token),baleFor=token=>new Bale(token),
  now=Date.now,
  pack=(doc,env)=>runJsonWorker('/usr/bin/python3',reportWorker('pack-original.py'),doc,
    {maxBytes:45_000_000,timeoutMs:65_000,env}),
}={}) {
  let db;
  const [cmd,id]=args;
  try{
    if(!env.STATE_DIR||!/^[1-9]\d{1,19}$/.test(env.BALE_OWNER_ID??''))throw new Error('missing-config');
    db=new OriginalExports(env.STATE_DIR,{now});
    if(cmd==='claim'){
      const job=db.claim();
      if(!job)io.log('null');
      else{
        try{
          if(!job.kind){
            const people=db.roster(job.id,await fintoFor(env.FINTO_TOKEN).persons(true));
            io.log(JSON.stringify({...job,people}));
          }else if(['vacation-details','project-report'].includes(job.kind)){
            const person=db.resolvePerson(job.id,await fintoFor(env.FINTO_TOKEN).persons(false));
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
      const bytes=await pack(doc,env);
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
  finally{db?.close();}
  return 0;
}

export function main(){
  process.umask(0o077);
  return run();
}
if(isEntryPoint(import.meta.url))process.exitCode=await main();
