import {DatabaseSync} from 'node:sqlite';
import {chmodSync,existsSync,lstatSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {personIdentity} from '../../domain/report-catalog.mjs';

const MAX_PEOPLE=1000;
const MAX_BYTES=700_000;
const collator=new Intl.Collator('fa',{numeric:true});
const sort=(a,b)=>Number(b.active)-Number(a.active)||collator.compare(a.name,b.name)||collator.compare(a.code,b.code)||a.id.localeCompare(b.id);

export function officialPersonnel(rows) {
 if(!Array.isArray(rows)||!rows.length||rows.length>MAX_PEOPLE)throw new Error('roster-empty-or-too-large');
 const people=rows.map(p=>{
  if(!p||typeof p.is_active!=='boolean'||
    (typeof p.first_name!=='string'&&typeof p.last_name!=='string'))
   throw new Error('roster-record-invalid');
  return {...personIdentity({id:p.id,name:[p.first_name,p.last_name].filter(x=>typeof x==='string'&&x.trim()).join(' '),
   code:String(p.personnel_code??'').trim()}),active:p.is_active};
 });
 if(new Set(people.map(p=>p.id)).size!==people.length||new Set(people.map(p=>JSON.stringify([p.name,p.code]))).size!==people.length)
  throw new Error('roster-duplicate-identity');
 return people.sort(sort);
}

export class PersonnelRoster {
 constructor(folder,{now=Date.now,busyMs=50}={}) {
  if(typeof now!=='function'||!Number.isSafeInteger(busyMs)||busyMs<0||busyMs>4000)throw new RangeError('roster-options');
  const state=resolve(folder),path=resolve(state,'personnel-roster.sqlite');
  mkdirSync(state,{recursive:true,mode:0o700});
  const dir=lstatSync(state);
  if(!dir.isDirectory()||(dir.mode&0o077)!==0)throw new Error('nonprivate-roster-state');
  for(const file of [path,path+'-wal',path+'-shm'])if(existsSync(file)&&!lstatSync(file).isFile())throw new Error('invalid-roster-state-file');
  this.now=now;
  this.db=new DatabaseSync(path);
  try{
   chmodSync(path,0o600);
   this.db.exec("PRAGMA busy_timeout="+busyMs+"; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;"+
    "CREATE TABLE IF NOT EXISTS roster (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL,captured INTEGER NOT NULL,people TEXT NOT NULL);"+
    "CREATE TABLE IF NOT EXISTS roster_refresh (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL)");
   for(const suffix of ['-wal','-shm'])if(existsSync(path+suffix))chmodSync(path+suffix,0o600);
  }catch(e){this.db.close();throw e;}
 }
 snapshot(){
  const row=this.db.prepare('SELECT captured,people FROM roster WHERE id=1').get();
  if(!row)return null;
  if(!Number.isSafeInteger(row.captured)||Buffer.byteLength(row.people)>MAX_BYTES)throw new Error('invalid-roster-snapshot');
  const people=JSON.parse(row.people);
  if(!Array.isArray(people)||!people.length||people.length>MAX_PEOPLE)throw new Error('invalid-roster-snapshot');
  return {captured:row.captured,people};
 }
 async refresh(finto){
  const started=this.now();
  const {revision}=this.db.prepare(`INSERT INTO roster_refresh VALUES(1,1) ON CONFLICT(id) DO UPDATE
    SET revision=roster_refresh.revision+1 RETURNING revision`).get();
  const people=officialPersonnel(await finto.persons(false)), captured=this.now();
  if(!Number.isSafeInteger(revision)||!Number.isSafeInteger(started)||!Number.isSafeInteger(captured)||started<0||captured<started)
   throw new Error('invalid-roster-clock');
  const payload=JSON.stringify(people);
  if(Buffer.byteLength(payload)>MAX_BYTES)throw new Error('roster-size');
  this.db.prepare(`INSERT INTO roster VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET
   revision=excluded.revision,captured=excluded.captured,people=excluded.people
   WHERE excluded.revision>roster.revision AND excluded.captured>=roster.captured`).run(revision,captured,payload);
  return this.snapshot();
 }
 close(){this.db.close();}
}
