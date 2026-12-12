import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Finto,Bale} from './clients.mjs';
import {snapshotTime} from './cache.mjs';
import {OriginalExports} from './original-exports.mjs';
process.umask(0o077);
let db;
const [cmd,id]=process.argv.slice(2);
try{
 if(!process.env.STATE_DIR||!/^[1-9]\d{1,19}$/.test(process.env.BALE_OWNER_ID??''))throw new Error('missing-config');
 db=new OriginalExports(process.env.STATE_DIR);
 if(cmd==='claim'){
  const job=db.claim();
  if(!job){console.log('null');}
  else{
   try{
    const people=db.roster(job.id,await new Finto(process.env.FINTO_TOKEN).persons(true));
    console.log(JSON.stringify({...job,people}));
   }catch{db.mark(job.id,'claimed','failed');throw new Error('active-roster-unverified');}
  }
 }else if(cmd==='submit'){
  const doc=db.verifyManifest(id,JSON.parse(readFileSync(0,'utf8')));
  const dir=dirname(fileURLToPath(import.meta.url));
  const p=spawnSync('/usr/bin/python3',[resolve(dir,'pack-original.py')],{input:JSON.stringify(doc),maxBuffer:45_000_000,timeout:65000,env:process.env});
  if(p.status!==0)throw new Error('unverified-files');
  const stored=db.remember(doc,p.stdout), b=new Bale(process.env.BALE_TOKEN);
  db.mark(id,'prepared','sending');
  try {
   const r=await b.archive(process.env.BALE_OWNER_ID,stored.bytes,doc.range,'خروجی‌های اصلی فینتو | Excel و PDF\nشمارهٔ پیگیری: '+id+'\n'+snapshotTime(stored.captured));
   if(!Number.isSafeInteger(r?.message_id))throw new Error('unconfirmed');
   db.mark(id,'sending','sent');
   console.log('Official vendor archive delivered. Number of employees:',stored.count);
  }catch{db.mark(id,'sending','uncertain');console.error('Delivery unconfirmed; original ZIP saved and no automatic retry.');process.exitCode=2;}
 }else if(cmd==='fail'){
  db.mark(id,'claimed','failed');
  const b=new Bale(process.env.BALE_TOKEN);
  await b.send(process.env.BALE_OWNER_ID,'دانلود خروجی اصلی فینتو برای درخواست '+id+' کامل نشد و فایل ناقص یا بازسازی‌شده نفرستادم.');
  console.log('Original export stopped without fabricated files.');
 }else throw new Error('bad-command');
}catch{console.error('Original export blocked. Do not invent or substitute reports.');process.exitCode=1;}
finally{db?.close();}
