import { periodDays } from './attendance.mjs';
import { validRange,validReportRange } from './report-range.mjs';
import {heading,label} from './format.mjs';

const base='https://attendance.finto.ir';
const defs={
 'performance':{path:'/performance',title:'گزارش کارکرد',period:'range',format:'zip',files:['pdf','xlsx']},
 'vacation-report':{path:'/vacation-report',title:'گزارش مرخصی شرکت',period:'month',format:'xlsx',files:['xlsx']},
 'vacation-details':{path:'/vacation-details',title:'ریز سالانهٔ مرخصی پرسنل',period:'year',format:'xlsx',files:['xlsx'],scopes:['person']},
 'project-report':{path:'/project/report',title:'گزارش پروژه',period:'range',format:'xlsx',files:['xlsx'],scopes:['project','person']},
};
export const reports=Object.freeze(Object.fromEntries(Object.entries(defs).map(([kind,v])=>
 [kind,Object.freeze({...v,files:Object.freeze(v.files), scopes:Object.freeze(v.scopes??[]),source:base+v.path})])));
const iso=/^\d{4}-\d{2}-\d{2}$/;
const officialId=id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(id);
export function nameOf(value){
 if(typeof value!=='string'||value.length>135||/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value))throw new Error('invalid-report-scope-name');
 const name=value.normalize('NFKC').replace(/\s+/gu,' ').trim();
 if(!name||name.length>135)throw new Error('invalid-report-scope-name');
 return name;
}
export function personIdentity(value){
 if(!officialId(value?.id)||typeof value.code!=='string'||!/^\S{1,40}$/u.test(value.code)||
    !/^[\p{L}\p{N}_-]+$/u.test(value.code))throw new Error('invalid-roster-identity');
 return {id:value.id,name:nameOf(value.name),code:value.code};
}
function yearOf(year){
 if(!Number.isInteger(year)||year<1300||year>1499)throw new Error('invalid-report-year');
 return year;
}
export function monthOf(month){
 const year=yearOf(month?.year);
 if(!Number.isInteger(month?.month)||month.month<1||month.month>12)throw new Error('invalid-report-month');
 return {year,month:month.month};
}
export function readableMonth(value){
 const m=monthOf(value);return m.year+'/'+String(m.month).padStart(2,'0');
}
export function selectReport(spec){
 if(!Object.hasOwn(reports,spec?.kind))throw new Error('unknown-report-kind');
 const {kind}=spec, def=reports[kind];
 const keys=new Set(['kind',def.period,...(def.scopes.length?['scope']:[])]);
 if(Object.keys(spec).some(k=>!keys.has(k)))throw new Error('unsupported-report-period-or-scope');
 const out=def.period==='range'?{kind,range:validReportRange(spec.range)}:def.period==='month'?
  {kind,month:monthOf(spec.month)}:{kind,year:yearOf(spec.year)};
 if(def.scopes.length){
  if(!spec.scope||Object.keys(spec.scope).length!==def.scopes.length)throw new Error('missing-report-scope');
  out.scope=Object.fromEntries(def.scopes.map(kind=>{
   const selected=spec.scope[kind];
   if(!selected)throw new Error('missing-report-scope');
   const supplied=Object.keys(selected);
   if(kind==='person'&&supplied.length===3&&['id','name','code'].every(k=>Object.hasOwn(selected,k)))
    return [kind,personIdentity(selected)];
   if(supplied.length!==1||!Object.hasOwn(selected,'name'))throw new Error('missing-report-scope');
   return [kind,{name:nameOf(selected.name)}];
  }));
 }else if(spec.scope!==undefined)throw new Error('unexpected-report-scope');
 return out;
}
export const reportKey=spec=>JSON.stringify(selectReport(spec));
export function titleForReport(spec){
 const x=selectReport(spec),def=reports[x.kind];
 const part=x.range?label('بازه',x.range.from+' تا '+x.range.to):x.month?label('ماه',readableMonth(x.month)):label('تمام سال',x.year);
 const scope=def.scopes.map(k=>'\n'+label(k==='person'?'پرسنل':'پروژه',x.scope[k].name)).join('');
 return heading(def.title+' | خروجی اصلی فینتو')+'\n'+part+scope;
}
export function documentForReport(spec){
 const x=selectReport(spec),def=reports[x.kind];
 const date=x.range?x.range.from+'_'+x.range.to:x.month?readableMonth(x.month):String(x.year);
 return {name:'finto-'+x.kind+'-'+date.replaceAll('/','-')+'.'+def.format,
  mime:def.format==='zip'?'application/zip':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'};
}
function yearSpan(year){
 const from=year+'/01/01'; let to=year+'/12/30';
 try{periodDays(to,to);}catch{to=year+'/12/29';}
 return {from,to};
}
export function verifyCatalogProof(spec,person,proof,{now,gregorian,filePath}){
 const selected=selectReport(spec),def=reports[selected.kind];
 if(proof?.kind!==selected.kind||proof.source!==def.source||
    !Number.isSafeInteger(proof.checkedAt)||Math.abs(now-proof.checkedAt)>3600000||
    !Array.isArray(proof.entries)||proof.entries.length!==1)throw new Error('incomplete-catalog-proof');
 const row=proof.entries[0];
 const u=new URL(row.reportUrl);
 if(u.origin+u.pathname!==def.source||u.username||u.password||!row.filters||Array.isArray(row.filters))throw new Error('wrong-report-page');
 const allowedFilters=new Set([def.period,...def.scopes]);
 if(Object.keys(row.filters).length!==allowedFilters.size||Object.keys(row.filters).some(k=>!allowedFilters.has(k)))
  throw new Error('unexpected-report-filters');
 if(selected.range){
  const r=validRange(row.filters.range);
  if(r.from!==selected.range.from||r.to!==selected.range.to)throw new Error('report-range-mismatch');
  for(const k of ['from','to']){
   const values=u.searchParams.getAll(k);
   if(values.length>1||(values.length&&values[0]!==r[k]&&(!iso.test(values[0])||values[0]!==gregorian(r[k]))))
    throw new Error('report-url-range-mismatch');
  }
 }else if(selected.month){
  const m=monthOf(row.filters.month);
  if(m.year!==selected.month.year||m.month!==selected.month.month)throw new Error('report-month-mismatch');
  for(const k of ['year','month']){
   const values=u.searchParams.getAll(k);
   if(values.length>1||(values.length&&(!/^\d{1,4}$/.test(values[0])||Number(values[0])!==m[k])))throw new Error('report-url-month-mismatch');
  }
 }else{
  if(yearOf(row.filters.year)!==selected.year)throw new Error('report-year-mismatch');
  const values=u.searchParams.getAll('year');
  if(values.length>1||(values.length&&values[0]!==String(selected.year))||u.searchParams.has('month'))
   throw new Error('report-url-year-mismatch');
 }
 for(const scope of def.scopes){
  const hit=row.filters[scope];
  if(nameOf(hit?.name)!==selected.scope[scope].name)throw new Error('report-scope-mismatch');
  if(scope==='person'){
   const binding=selected.scope.person;
   if(!officialId(hit?.id)||!person||hit.id!==person.id||nameOf(hit.name)!==person.name||
      (binding.id!==undefined&&(binding.id!==person.id||binding.code!==person.code)))
    throw new Error('report-person-mismatch');
  }
  if(scope==='project'&&(hit.unique!==true||(hit.id!==undefined&&!officialId(hit.id))))
   throw new Error('project-not-uniquely-verified');
  const values=u.searchParams.getAll(scope);
  if(values.length>1||(values.length&&values[0]!==hit.id))throw new Error('report-url-scope-mismatch');
 }
 for(const k of ['person','project']){
  if(!def.scopes.includes(k)&&u.searchParams.has(k))throw new Error('unexpected-url-scope');
 }
 const file={label:'finto-'+selected.kind};
 const provided=['pdf','xlsx'].filter(k=>row[k]!==undefined);
 if(provided.length!==def.files.length||!def.files.every(k=>provided.includes(k)))throw new Error('wrong-report-formats');
 for(const ext of def.files){
  if(!filePath(row[ext])||Object.values(file).includes(row[ext]))throw new Error('wrong-report-download');
  file[ext]=row[ext];
 }
 if(def.scopes.includes('person')&&(!person?.code||typeof person.code!=='string'))throw new Error('unverified-personnel-code');
 const metadata=selected.range?{range:selected.range,...(def.scopes.includes('project')?{
  project:selected.scope.project.name,person:selected.scope.person.name,personnelCode:person.code,
 }:{})}:selected.month?{month:selected.month}:{range:yearSpan(selected.year),person:selected.scope.person.name,personnelCode:person.code,emptyConfirmed:row.tableEmpty===true};
 return {kind:selected.kind,spec:selected,format:def.format,captured:proof.checkedAt,files:[file],metadata};
}
