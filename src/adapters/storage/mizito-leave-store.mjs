import {DatabaseSync} from 'node:sqlite';
import {chmodSync, lstatSync, mkdirSync} from 'node:fs';
import {join, resolve} from 'node:path';

function ensurePrivate(path, kind, missing=false){
 let stat;
 try{stat=lstatSync(path);}catch(e){if(missing&&e.code==='ENOENT')return;throw e;}
 if(!(kind==='directory'?stat.isDirectory():stat.isFile())||(stat.mode&0o077))
  throw new Error('unsafe-mizito-leave-state');
}

/** Separate state from the owner-only Bale leave queue. */
export class MizitoLeaveStore {
 constructor(directory){
  const dir=resolve(directory);
  mkdirSync(dir,{recursive:true,mode:0o700});
  ensurePrivate(dir,'directory');
  const path=join(dir,'mizito-leave.sqlite');
  for(const name of ['', '-wal','-shm','-journal'])ensurePrivate(path+name,'file',true);
  this.db=new DatabaseSync(path);
  try{
   chmodSync(path,0o600);
   this.db.exec(`PRAGMA busy_timeout=50; PRAGMA synchronous=FULL;
     CREATE TABLE IF NOT EXISTS mizito_leave (id TEXT PRIMARY KEY, phase TEXT NOT NULL, payload TEXT NOT NULL)`);
  }catch(e){this.db.close();throw e;}
 }
 get(id){
  const row=this.db.prepare('SELECT phase,payload FROM mizito_leave WHERE id=?').get(id);
  return row?{phase:row.phase,...JSON.parse(row.payload)}:null;
 }
 insert(id,payload){
  return this.db.prepare("INSERT OR IGNORE INTO mizito_leave VALUES(?,'opening',?)")
   .run(id,JSON.stringify(payload)).changes===1;
 }
 move(id,expected,phase,payload){
  return this.db.prepare('UPDATE mizito_leave SET phase=?,payload=? WHERE id=? AND phase=?')
   .run(phase,JSON.stringify(payload),id,expected).changes===1;
 }
 resumableIds(){
  return this.db.prepare(`SELECT id FROM mizito_leave WHERE phase IN
    ('awaiting-manager','tag-ready','finto-ready','letter-report-ready','bale-report-ready') ORDER BY id`)
   .all().map(row=>row.id);
 }
 close(){this.db.close();}
}
