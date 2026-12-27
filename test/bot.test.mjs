import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { Bale,Finto } from '../clients.mjs';
import { makeApp } from '../app.mjs';
import { parseRange,jalali,due,REPORT,rowsForArchive,workTypes } from '../core.mjs';

const range={from:'1405/09/01',to:'1405/09/02'};
const roster=[
  {id:'a',first_name:'رضا',last_name:'آزمایشی',personnel_code:'101',is_active:true},
  {id:'b',first_name:'دوم',last_name:'غیرفعال',personnel_code:'102',is_active:false}
];
const t=(hour,minute)=>({hour,minute});
const seeded=from=>({date:from,total_time:t(8,15),present_time:t(8,0),shift_duty_time:t(8,0),total_add_work_time:t(0,15),total_absent:t(0,0),private:'never'});
const records=[{person_id:'a',timesheet:[seeded(range.from),seeded(range.to)]}];
const category=(category_enName,enName,fa_name)=>({category_enName,category_items:[{enName,fa_name,configs:[{enName,fa_name,is_active:true}]}]});
const configs=[category('entrance','entrance','تردد دستی'),category('vacation','vacation','مرخصی ساعتی')];
const eligible={id:'aabb',title:'تردد دستی',status:'0',disable:false,work_flow:[],person:{id:'a',personnel_code:'101'}};
const dt=new Date('2026-12-12T08:30:00Z');
const msg=(text,chat='private',from=9,id=9)=>({text,from:{id:from},chat:{id,type:chat}});
const ok=data=>new Response(JSON.stringify(data),{status:200,headers:{'Content-Type':'application/json'}});

function fixture(opts={}){
 const sent=[], exports=[],saved=[];
 const finto={persons:async()=>roster,
   config:async()=>configs,groups:async()=>[{id:'g'}],
   requests:async()=>[eligible,{...eligible,id:'cc',title:'مرخصی ساعتی'}]};
 const bale={send:async(id,body,kb)=>sent.push({id,body,kb})};
 const originals={peek:()=>null,request:(id,range)=>{exports.push({id,range});return 'queued';}};
 const app=makeApp({bale,finto,owner:'9',originals,now:()=>+dt,
   configured:['entrance'],remember:id=>saved.push(id),attempted:id=>saved.includes(id),...opts});
 return {app,sent,exports,saved};
}
test('Persian days and strict date range',()=>{
 assert.deepEqual(parseRange('۱۴۰۵/۰۹/۰۱ تا ١٤٠٥-٠٩-٠٢'),range);
 for(const s of ['۱۴۰۵/۰۹/۳۱ تا ۱۴۰۵/۱۰/۰۱','1405/09/03 1405/09/02','1405/01/01 1405/06/01','1405/12/30 1406/01/01'])
  assert.throws(()=>parseRange(s));
 assert.equal(jalali(dt),'1405/09/21');
});
test('manual attendance is due only in the first five minutes at 10, 14 and 21 Tehran',()=>{
 for(const [utc,slot] of [['06:30','10'],['10:30','14'],['17:30','21']]){
   const [h,m]=utc.split(':').map(Number);
   const at=Date.UTC(2026,11,12,h,m);
   assert.equal(due(new Date(at-1)),null);
   assert.equal(due(new Date(at)),`1405/09/21-${slot}`);
   assert.equal(due(new Date(at+299_999)),`1405/09/21-${slot}`);
   assert.equal(due(new Date(at+300_000)),null);
 }
 assert.equal(due(dt),null); // Retired noon slot.
});
test('No leave category can be enabled',()=>{
 assert.throws(()=>workTypes(configs,['vacation']));
 assert.throws(()=>workTypes([category('vacation','entrance','مرخصی')],['entrance']));
 assert.throws(()=>workTypes([...configs,configs[0]],['entrance']));
});
test('Only owner private chat can request exact-range original files using typed date entry',async()=>{
 const {app,sent,exports}=fixture();
 await app.message(msg(REPORT,'group'));
 await app.message(msg(REPORT,'private',8));
 assert.equal(sent.length,0);
 await app.message(msg('/start'));
 assert.equal(sent[0].kb.keyboard[0][0].text,'شروع مجدد');
 assert.equal(sent[1].kb.inline_keyboard[0][0].text,'وضعیت امروز');
 await app.message(msg(REPORT));
 await app.message(msg('1405/09/02 1405/09/01'));
 await app.message(msg('۱۴۰۵/۰۹/۲۲ تا ۱۴۰۵/۰۹/۲۳'));
 assert.equal(exports.length,0);
 await app.message(msg('۱۴۰۵/۰۹/۰۱ تا ۱۴۰۵/۰۹/۰۲'),50);
 assert.deepEqual(exports,[{id:50,range}]);
 assert.equal(sent.at(-1).id,'9');
 assert.match(sent.at(-1).body,/شمارهٔ پیگیری: 50/);
});
test('Out of range, missing day, and unexpected employee block ZIP',()=>{
 assert.throws(()=>rowsForArchive(roster,[{person_id:'b',timesheet:[]}],range));
 assert.throws(()=>rowsForArchive(roster,[{person_id:'a',timesheet:[seeded(range.from)]}],range));
 assert.throws(()=>rowsForArchive(roster,[{person_id:'a',timesheet:[seeded(range.from),seeded('1405/09/03')]}],range));
});
test('Live Finto date ISO Gregorian is converted, checked and printed as Jalali',()=>{
 const actual=[{person_id:'a',timesheet:[seeded('2026-11-22'),seeded('2026-11-23')]}];
 assert.deepEqual(rowsForArchive(roster,actual,range)[0].rows.map(r=>r[0]),[range.from,range.to]);
 assert.throws(()=>rowsForArchive(roster,[{person_id:'a',timesheet:[seeded('2026-11-22'),seeded('2026-02-31')]}],range));
});
test('Preview does not mutate and sends counts only',async()=>{
 const {app,sent,saved}=fixture();
 await app.scan(dt);
 assert.deepEqual(saved,[]);
 assert.match(sent[0].body,/حالت آزمایشی/);
 assert.match(sent[0].body,/\*واجد شرایط:\* 1/);
 assert.doesNotMatch(sent[0].body,/101|aabb/);
});
test('Approval only after repeat check and never for leave; cannot repeat same request',async()=>{
 const hits=[];
 const {app,sent}=fixture({approver:async r=>{hits.push(r.id);return true;}});
 await app.scan(dt); await app.scan(dt);
 assert.deepEqual(hits,['aabb']);
 assert.match(sent[0].body,/\*تأیید قطعی:\* 1/);
 assert.match(sent[1].body,/\*تأیید قطعی:\* 0/);
});
test('Ambiguous browser outcome is never retried',async()=>{
 let actions=0;
 const {app,sent,saved}=fixture({approver:async()=>{actions++;return false;}});
 await app.scan(dt); await app.scan(dt);
 assert.equal(actions,1);
 assert.deepEqual(saved,['aabb']);
 assert.match(sent[0].body,/بررسی دستی/);
});
test('Multi-stage requests and non-pending statuses untouched',async()=>{
 let actions=0;
 const {app}=fixture({approver:async()=>{actions++;return true;},finto:{
   persons:async()=>roster,config:async()=>configs,groups:async()=>[{id:'g'}],
   requests:async()=>[{...eligible,work_flow:[{status:0}]},{...eligible,id:'xx',status:'1'}]
 }});
 await app.scan(dt);
 assert.equal(actions,0);
});
test('Finto official request/response; Bale uses multipart ZIP and private destination',async()=>{
 const calls=[];
 const f=new Finto('fake',async (url,init)=>{calls.push([url,init]);return ok({data:[]});});
 await f.persons(true);
 await f.requests(range,'entrance',['g'],['101']);
 await f.timesheet(range,['a']);
 assert.match(calls[0][0],/persons\?is_active=1$/);
 assert.equal(new URL(calls[1][0]).searchParams.get('type[]'),'entrance');
 assert.equal(calls[2][1].headers.token,'fake');
 assert.equal(calls[2][1].body,'{"persons":["a"]}');
 const b=new Bale('123:fake',async(url,init)=>{calls.push([url,init]);return ok({ok:true,result:{message_id:7}});});
 await b.archive('9',Buffer.from('zip'),range);
 assert.equal(calls[3][1].body.get('chat_id'),'9');
 assert.equal(calls[3][1].body.get('protect_content'),'true');
 assert.match(calls[3][1].body.get('document').name,/\.zip$/);
 await b.edit('9',8,'متن',{inline_keyboard:[]});
 assert.match(calls[4][0],/editMessageText$/);
 assert.deepEqual(JSON.parse(calls[4][1].body),{chat_id:'9',message_id:8,text:'متن',reply_markup:{inline_keyboard:[]}});
});
test('Renderer writes a readable Persian PDF in a ZIP from fixture input',()=>{
 const data={...range,persons:rowsForArchive(roster,records,range)};
 const r=spawnSync(process.env.PDF_PYTHON||'/usr/bin/python3',['render.py'],{input:JSON.stringify(data)});
 assert.equal(r.status,0,r.stderr.toString());
 assert.equal(r.stdout.subarray(0,2).toString(),'PK');
 const inspected=spawnSync('/usr/bin/python3',['-c',
 'import sys,io,zipfile; z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())); assert z.testzip() is None; assert z.namelist()==["attendance-001.pdf"]; assert z.read(z.namelist()[0]).startswith(b"%PDF-");'],{input:r.stdout});
 assert.equal(inspected.status,0,inspected.stderr.toString());
});
