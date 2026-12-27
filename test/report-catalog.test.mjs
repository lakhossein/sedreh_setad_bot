import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {makeApp} from '../app.mjs';
import {OriginalExports} from '../original-exports.mjs';
import {reports,reportKey,titleForReport} from '../report-catalog.mjs';
import {selectCatalogMenu} from '../catalog-menu.mjs';
import {keyboard,selectMenu} from '../menu.mjs';
import {Bale} from '../clients.mjs';
import {run as runExports} from '../src/services/exports/main.mjs';

const now=new Date('2026-12-12T14:30Z');
const range={from:'1405/09/01',to:'1405/09/15'};
const month={year:1405,month:9};
const person={id:'employee-a',name:'نام نمونه',code:'107'};
const work={kind:'performance',range}, vacation={kind:'vacation-report',month};
const details={kind:'vacation-details',year:1405,scope:{person:{name:person.name}}};
const project={kind:'project-report',range,scope:{project:{name:'پروژه نمونه'},person:{name:person.name}}};
const file=i=>'/opt/codex/downloads/01234567-1111-2222-3333-0123456789ab/'+i+'1234567-1111-2222-3333-0123456789ab';
const sources=kind=>reports[kind].source;
const payload=(spec,filters)=>({kind:spec.kind,source:sources(spec.kind),checkedAt:+now,
 entries:[{reportUrl:sources(spec.kind),filters,xlsx:file(1),...(spec.kind==='performance'?{pdf:file(2)}:{})}]});
const qr=data=>({id:'tap',from:{id:99},data,message:{chat:{id:99,type:'private'},message_id:50}});
const msg=text=>({text,from:{id:99},chat:{id:99,type:'private'},date:+now/1000});

function setup(t){
 const dir=mkdtempSync(join(tmpdir(),'finto-report-catalog-'));
 const originals=new OriginalExports(dir,{now:()=>+now});
 t.after(()=>{originals.close();rmSync(dir,{force:true,recursive:true});});
 return {dir,originals};
}
const fakeZip=Buffer.alloc(96,7);fakeZip.write('504b0304',0,'hex');
const fullKeyboard=(k)=>k.inline_keyboard.every(row=>row.length===1&&row[0].text.length<=26);
test('All labeled menu controls are full width; only short numeric calendar days use a grid',()=>{
 assert.ok(fullKeyboard(keyboard));
 for(const key of ['v4:summaries','v4:muse','v4:ver','v4:reports','v4:q:week'])
  assert.ok(fullKeyboard(selectMenu(key,now).kb),key);
 for(const key of ['v4:catalog','v4:cat:p','v4:cat:vr','v4:cat:vd','v4:cat:pj','v4:cm:vr:1405:9','v4:cm:vd:1405'])
  assert.ok(fullKeyboard(selectCatalogMenu(key,now).kb),key);
 const dayRows=selectMenu('v4:c:S:1405-09',now).kb.inline_keyboard.filter(row=>row.length>1);
 assert.ok(dayRows.length&&dayRows.every(row=>row.every(b=>/^[۰-۹]{1,2}$/.test(b.text))));
});
test('Attendance legacy is distinct; monthly leave is company-wide and leave details are annual only',()=>{
 const all=selectCatalogMenu('v4:catalog',now).kb.inline_keyboard.flat();
 assert.equal(all[0].callback_data,'v4:ready');
 assert.equal(all[1].callback_data,'v4:reports');
 assert.deepEqual(selectCatalogMenu('v4:cx:vr:1405:9:c',now),{action:'catalog-request',spec:vacation,update:false});
 assert.deepEqual(selectCatalogMenu('v4:cx:vd:1405:c',now).spec,{kind:'vacation-details',year:1405});
 assert.match(selectCatalogMenu('v4:cat:vd',now).text,/تمام سال/);
 for(const data of ['v4:cx:vr:1405:10:c','v4:cx:vr:1405:0:c','v4:cx:vd:1405:9:c','v4:cx:vd:1406:c',
     'v4:cr:p:zip:1405-09-15:1405-09-01','v4:cr:p:zip:1405-09-01:1405-09-15:extra'])
  assert.equal(selectCatalogMenu(data,now),null,data);
 assert.throws(()=>reportKey({...details,month}));
 assert.notEqual(reportKey(vacation),reportKey(details));
});
test('Durable selections share one browser claim; original files never cross kind, range, month or person',t=>{
 const {originals,dir}=setup(t);
 assert.equal(originals.request(1,range),'queued');
 assert.equal(originals.requestReport(1,work),'duplicate');
 assert.equal(originals.requestReport(2,work),'queued');
 assert.equal(originals.requestReport(3,vacation),'queued');
 assert.deepEqual(originals.claim().range,range);
 assert.equal(originals.claim(),null);
 originals.mark(1,'claimed','failed');
 const other=new OriginalExports(dir,{now:()=>+now});
 try{
  assert.deepEqual(other.claim(),{id:'2',...work,source:sources(work.kind),gregorian:{from:'2026-11-22',to:'2026-12-06'}});
  assert.equal(originals.claim(),null);
  const doc=originals.verifyReportManifest(2,payload(work,{range}));
  assert.equal(doc.format,'zip');
  originals.rememberReport(doc,fakeZip);
  originals.mark(2,'prepared','sending');
  originals.mark(2,'sending','sent');
  assert.deepEqual(originals.cachedReport(work).bytes,fakeZip);
  assert.equal(originals.cached(range),null);
  assert.equal(originals.cachedReport({...work,range:{...range,to:'1405/09/14'}}),null);
  assert.equal(originals.cachedReport(vacation),null);
  assert.deepEqual(other.claim(),{id:'3',...vacation,source:sources(vacation.kind)});
  const next=originals.verifyReportManifest(3,payload(vacation,{month}));
  originals.rememberReport(next,fakeZip);
  assert.equal(originals.cachedReport(vacation).format,'xlsx');
  assert.equal(originals.cachedReport({...vacation,month:{year:1405,month:8}}),null);
 }finally{other.close();}
});
test('Scope proof checks actual official page, exact dates, exact unique person and correct formats',t=>{
 const {originals}=setup(t);
 originals.requestReport(2,details);originals.claim();
 const roster=[{id:person.id,first_name:'نام',last_name:'نمونه',personnel_code:person.code}];
 assert.throws(()=>originals.resolvePerson(2,[...roster,{...roster[0],id:'duplicate'}]));
 assert.throws(()=>originals.verifyReportManifest(2,payload(details,{year:1405,person})));
 assert.deepEqual(originals.resolvePerson(2,roster),person);
 for(const filters of [{year:1404,person},{year:1405,person:{...person,id:'wrong'}},{year:1405,person,month}]){
  assert.throws(()=>originals.verifyReportManifest(2,payload(details,filters)));
 }
 const correct=payload(details,{year:1405,person});
 const bad=structuredClone(correct);bad.entries[0].reportUrl='https://elsewhere.invalid/vacation-details';
 assert.throws(()=>originals.verifyReportManifest(2,bad));
 const url=structuredClone(correct);url.entries[0].reportUrl+='?year=1405&month=9';
 assert.throws(()=>originals.verifyReportManifest(2,url));
 const doc=originals.verifyReportManifest(2,correct);
 assert.deepEqual(doc.metadata.range,{from:'1405/01/01',to:'1405/12/29'});
 originals.rememberReport(doc,fakeZip);
 assert.equal(originals.cachedReport({...details,scope:{person:{name:'نام دیگر'}}}),null);
 assert.equal(originals.cachedReport({...details,year:1404}),null);
 assert.match(titleForReport(details),/تمام سال 1405/);
});
test('Unverified project option and missing filter are blocked; exact unique label need not invent an ID',t=>{
 const {originals}=setup(t);
 assert.throws(()=>originals.requestReport(1,{kind:'project-report',range}),/missing-report-scope/);
 originals.requestReport(2,project);originals.claim();
 originals.resolvePerson(2,[{id:person.id,first_name:'نام',last_name:'نمونه',personnel_code:person.code}]);
 for(const p of [undefined,{name:'پروژه نمونه'},{name:'دیگر',unique:true}]){
  assert.throws(()=>originals.verifyReportManifest(2,payload(project,{range,project:p,person})));
 }
 assert.equal(originals.verifyReportManifest(2,payload(project,{range,project:{name:'پروژه نمونه',unique:true},person})).metadata.project,'پروژه نمونه');
});
test('Interactive annual report requires roster-button selection and confirmation and emits a durable receipt; project is off',async t=>{
 const {originals}=setup(t), events=[];
 const app=makeApp({owner:'99',now:()=>+now,originals,roster:{snapshot:()=>({captured:+now,people:[{...person,active:true}]})},projectReports:false,bale:{
  answer:async()=>{},send:async(_,text,kb)=>events.push({text,kb}),edit:async(_,mid,text,kb)=>events.push({mid,text,kb}),
 }});
 await app.callback(qr('v4:cr:pj:zip:1405-09-01:1405-09-15'),10);
 assert.match(events.at(-1).text,/فعلاً غیرفعال/);
 assert.equal(originals.claim(),null);
 await app.callback(qr('v4:cx:vd:1405:c'),11);
 assert.match(events.at(-1).text,/نام را از فهرست/);
 await app.callback(qr(events.at(-1).kb.inline_keyboard[0][0].callback_data),12);
 const pending=events.at(-1);
 assert.match(pending.text,/تمام سال 1405/);
 assert.equal(originals.claim(),null);
 const token=pending.kb.inline_keyboard[0][0].callback_data;
 assert.ok(!token.includes(person.name));
 await app.callback(qr(token),13);
 assert.match(events.at(-1).text,/شمارهٔ پیگیری: 13/);
 assert.deepEqual(originals.claim(),{id:'13',...details,scope:{person},source:sources(details.kind)});
});
test('Project uses its exact name plus a roster-button selection before confirmation and the standalone guide opens from home',async t=>{
 const {originals}=setup(t), events=[];
 const app=makeApp({owner:'99',now:()=>+now,originals,roster:{snapshot:()=>({captured:+now,people:[{...person,active:true}]})},bale:{
  answer:async()=>{},send:async(_,text,kb)=>events.push({text,kb}),edit:async(_,mid,text,kb)=>events.push({mid,text,kb}),
 }});
 assert.equal(keyboard.inline_keyboard.find(row=>row[0].callback_data==='v4:ver')[0].text,'راهنما');
 await app.callback(qr('v4:ver'),1);
 const guidance=events.at(-1);
 for(const phrase of ['خروجی‌های فینتو','تمام سال','نام پروژه','دانلود تازه','درخواست به Muse','تردد ناقص','ساعت ۹ تهران','/start'])assert.ok(guidance.text.includes(phrase));
 await app.callback(qr('v4:cr:pj:zip:1405-09-01:1405-09-15'),10);
 assert.match(events.at(-1).text,/نام پروژه/);
 await app.message(msg(project.scope.project.name),11);
 assert.match(events.at(-1).text,/نام را از فهرست/);
 assert.equal(originals.claim(),null);
 await app.callback(qr(events.at(-1).kb.inline_keyboard[0][0].callback_data),12);
 const pending=events.at(-1);
 assert.match(pending.text,/پروژه: پروژه نمونه/);
 assert.match(pending.text,/پرسنل: نام نمونه/);
 await app.callback(qr(pending.kb.inline_keyboard[0][0].callback_data),13);
 assert.match(events.at(-1).text,/شمارهٔ پیگیری: 13/);
 assert.deepEqual(originals.claim(),{id:'13',...project,scope:{...project.scope,person},source:sources(project.kind),gregorian:{from:'2026-11-22',to:'2026-12-06'}});
});
test('Single XLSX delivery is a protected original attachment, not a ZIP or renderer result',async()=>{
 const transport=[];
 const client=new Bale('123:fixture',async(url,init)=>{
  transport.push(init.body);
  return new Response(JSON.stringify({ok:true,result:{message_id:7}}));
 });
 await client.document('99',fakeZip,'finto-vacation-report-1405-09.xlsx','نمونه','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
 assert.equal(transport[0].get('chat_id'),'99');
 assert.equal(transport[0].get('protect_content'),'true');
 assert.equal(transport[0].get('document').name,'finto-vacation-report-1405-09.xlsx');
 assert.deepEqual(Buffer.from(await transport[0].get('document').arrayBuffer()),fakeZip);
});

test('Catalog worker validates a claimed job and the bot delivers only asynchronously verified saved bytes',async t=>{
 const {originals,dir}=setup(t), out=[], docs=[];
 originals.requestReport(41,vacation);
 const bale={answer:async()=>{},send:async()=>{},document:async(...args)=>{docs.push(args);return {message_id:9};}};
 const opts={env:{STATE_DIR:dir,BALE_OWNER_ID:'99'},now:()=>+now,io:{log:x=>out.push(x),error:x=>out.push(x)},
  fintoFor:()=>assert.fail('Company totals must not read a person roster'),baleFor:()=>bale,
  read:()=>JSON.stringify(payload(vacation,{month})),pack:async doc=>{
   assert.equal(doc.kind,'vacation-report');
   assert.equal(doc.format,'xlsx');
   assert.deepEqual(doc.metadata.month,month);
   return fakeZip;
  }};
 assert.equal(await runExports({...opts,args:['claim']}),0);
 assert.deepEqual(JSON.parse(out[0]),{id:'41',...vacation,source:sources(vacation.kind)});
 assert.equal(await runExports({...opts,args:['submit','41']}),0);
 assert.equal(docs.length,1);
 assert.deepEqual(docs[0].slice(0,3),['99',fakeZip,'finto-vacation-report-1405-09.xlsx']);
 assert.match(docs[0][3],/شمارهٔ پیگیری: 41/);
 assert.equal(await runExports({...opts,args:['submit','41']}),1);
 assert.equal(docs.length,1);
 const app=makeApp({owner:'99',now:()=>+now,originals,bale});
 await app.callback(qr('v4:cx:vr:1405:9:c'),42);
 assert.equal(docs.length,2);
 assert.deepEqual(docs[1].slice(0,3),['99',fakeZip,'finto-vacation-report-1405-09.xlsx']);
 assert.match(docs[1][3],/شمارهٔ پیگیری: 42/);
 assert.match(docs[1][3],/زمان دریافت داده:/);
 writeFileSync(join(originals.location,originals.peekReport(vacation).name),Buffer.alloc(fakeZip.length,1));
 assert.equal(await originals.cachedReportAsync(vacation),null);
 await app.callback(qr('v4:cx:vr:1405:9:c'),43);
 assert.equal(docs.length,2);
 assert.equal(originals.claim().id,'43');
});

test('Packager confirms XLSX metadata and preserves vendor bytes; off-by-one/missing filters fail',()=>{
 const script=`
import importlib.util,io,sys
from xml.sax.saxutils import escape
from zipfile import ZipFile
spec=importlib.util.spec_from_file_location('p',sys.argv[1])
p=importlib.util.module_from_spec(spec); spec.loader.exec_module(p)
def book(values):
    out=io.BytesIO()
    with ZipFile(out,'w') as z:
        z.writestr('[Content_Types].xml','test')
        z.writestr('xl/workbook.xml','test')
        groups={}
        for k,v in values.items():
            row=''.join(c for c in k if c.isdecimal())
            groups.setdefault(row,[]).append('<c r="'+k+'" t="inlineStr"><is><t>'+escape(v)+'</t></is></c>')
        rows=''.join('<row r="'+r+'">'+''.join(cells)+'</row>' for r,cells in groups.items())
        z.writestr('xl/worksheets/sheet1.xml','<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'+rows+'</sheetData></worksheet>')
    return out.getvalue()
def reject(fn):
    try: fn()
    except ValueError:return
    raise AssertionError('must reject an unverified scope')
work=book({'A1':'از تاریخ','B1':'۱۴۰۵/۹/۱','D1':'تا تاریخ','E1':'1405-09-15'})
month=book({'A1':'سال','B1':'1405','D1':'ماه','E1':'۹'})
year_header={'A1':'از تاریخ','B1':'1405/01/01','C1':'تا تاریخ','D1':'1405/12/29','A4':'کد پرسنلی','B4':'نام پرسنل'}
year=book(dict(year_header,A5='107',B5='نام نمونه',A6='107',B6='نام نمونه'))
bad_year=book(dict(year_header,A5='107',B5='نام نمونه',A6='108',B6='دیگر'))
empty_year=book(year_header)
project=book({'A1':'نام و نام خانوادگی','B1':'نام نمونه','C1':'کد پرسنلی','D1':'107',
  'A2':'از تاریخ','B2':'1405/09/01','C2':'تا تاریخ','D2':'1405/09/15','A3':'نام پروژه','B3':'پروژه نمونه'})
pdf=b'%PDF-1.4 synthetic bytes %%EOF'
files={'vendor.pdf':pdf,'work.xlsx':work,'month.xlsx':month,'year.xlsx':year}
p.checked=lambda path,ext:files[path]
period={'range':{'from':'1405/09/01','to':'1405/09/15'}}
d={'kind':'performance','format':'zip','metadata':period,'files':[{'label':'work-finto','pdf':'vendor.pdf','xlsx':'work.xlsx'}]}
with ZipFile(io.BytesIO(p.package(d))) as z:
    assert z.read('work-finto.pdf')==pdf and z.read('work-finto.xlsx')==work
reject(lambda:p.package(dict(d,metadata={'range':dict(period['range'],to='1405/09/14')})))
m={'kind':'vacation-report','format':'xlsx','metadata':{'month':{'year':1405,'month':9}},'files':[{'label':'finto-month','xlsx':'month.xlsx'}]}
assert p.package(m)==month
reject(lambda:p.package(dict(m,metadata={'month':{'year':1405,'month':8}})))
year_meta={'range':{'from':'1405/01/01','to':'1405/12/29'},'person':'نام نمونه','personnelCode':'107','emptyConfirmed':False}
d={'kind':'vacation-details','format':'xlsx','metadata':year_meta,'files':[{'label':'finto-details','xlsx':'year.xlsx'}]}
assert p.package(d)==year
reject(lambda:p.package(dict(d,metadata=dict(year_meta,range=period['range']))))
reject(lambda:p.verify_xlsx_scope('vacation-details',bad_year,year_meta))
reject(lambda:p.verify_xlsx_scope('vacation-details',empty_year,year_meta))
p.verify_xlsx_scope('vacation-details',empty_year,dict(year_meta,emptyConfirmed=True))
project_meta=dict(period,project='پروژه نمونه',person='نام نمونه',personnelCode='107')
p.verify_xlsx_scope('project-report',project,project_meta)
reject(lambda:p.verify_xlsx_scope('project-report',project,dict(project_meta,personnelCode='108')))
reject(lambda:p.verify_xlsx_scope('project-report',work,project_meta))
`;
 const packager=fileURLToPath(new URL('../src/workers/reports/pack-original.py',import.meta.url));
 const r=spawnSync('/usr/bin/python3',['-B','-c',script,packager],{encoding:'utf8',timeout:5000});
 assert.equal(r.status,0,r.stderr);
});
