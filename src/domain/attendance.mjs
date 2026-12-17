export const VERSION = '0.0.13';
export const REPORT = 'گزارش ساعات کاری';
export const TZ = 'Asia/Tehran';
export const TIMES = Object.freeze([10, 14, 21]);
const persian = new Intl.DateTimeFormat('en-US-u-ca-persian-nu-latn', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit'
});
const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ, hourCycle: 'h23', hour: '2-digit', minute: '2-digit'
});
const DAY = 86400000;
export function jalali(date) {
  const p = Object.fromEntries(persian.formatToParts(date).map(x=>[x.type,x.value]));
  return [p.year.padStart(4,'0'), p.month,p.day].join('/');
}
export function normalize(text) {
  return text.replace(/[۰-۹]/g, x=>String('۰۱۲۳۴۵۶۷۸۹'.indexOf(x)))
    .replace(/[٠-٩]/g, x=>String('٠١٢٣٤٥٦٧٨٩'.indexOf(x))).trim();
}
export function dateValue(input) {
  const value = normalize(input).replaceAll('-','/');
  const m = /^(1[34]\d\d)\/(0[1-9]|1[0-2])\/(0[1-9]|[12]\d|3[01])$/.exec(value);
  if (!m) throw new Error('date');
  const first = Date.UTC(+m[1]+621,2,18,12);
  for(let d=0;d<370;d++) {
    if(jalali(new Date(first+d*DAY))===value) return [value,first+d*DAY];
  }
  throw new Error('date');
}
export function parseRange(text,{maxDays=93}={}) {
  const m = /^(\d{4}[-/]\d{2}[-/]\d{2})\s+(?:تا\s+)?(\d{4}[-/]\d{2}[-/]\d{2})$/.exec(normalize(text));
  if (!m) throw new Error('range');
  const [from,a] = dateValue(m[1]), [to,b] = dateValue(m[2]);
  if(a>b || b-a>=maxDays*DAY) throw new Error('range');
  return {from,to};
}
export function due(date) {
  const [hour, minute] = clock.format(date).split(':').map(Number);
  return TIMES.includes(hour) && minute < 5 ? `${jalali(date)}-${hour}` : null;
}
export const shortWindow = (date, days=31) => ({from:jalali(new Date(+date-(days-1)*DAY)),to:jalali(date)});
export function allowed(message, owner) {
  return message?.chat?.type === 'private' && String(message.chat.id) === owner &&
    String(message.from?.id) === owner;
}
export function minutes(value) {
  if (!value || !/^\d{1,5}$/.test(String(value.hour)) || !/^\d{1,2}$/.test(String(value.minute)) ||
      Number(value.minute)>59) return null;
  return Number(value.hour)*60+Number(value.minute);
}
function reportDate(value) {
  const text=typeof value==='string'?normalize(value):'';
  if(/^1[34]\d{2}[-/]\d{2}[-/]\d{2}$/.test(text))return text.replaceAll('-','/');
  if(/^20\d{2}-\d{2}-\d{2}$/.test(text)){
    const parsed=new Date(text+'T12:00:00Z');
    if(Number.isFinite(+parsed)&&parsed.toISOString().slice(0,10)===text)return jalali(parsed);
  }
  return '';
}
export function rowsForArchive(persons, records, range) {
  const active = persons.filter(p=>p.is_active===true);
  if (!active.length) return [];
  const id = p=>String(p.id);
  if(active.some(p=>typeof p.id!=='string'||!p.id||typeof p.first_name!=='string'||typeof p.last_name!=='string') ||
     new Set(active.map(id)).size!==active.length) throw new Error('roster');
  const selected = new Set(active.map(id)), reports = new Map();
  for(const r of records) {
    if(!selected.has(r.person_id) || reports.has(r.person_id) || !Array.isArray(r.timesheet)) throw new Error('report-identity');
    reports.set(r.person_id,r.timesheet);
  }
  const fields=['total_time','present_time','shift_duty_time','total_add_work_time','total_absent'];
  return active.map(p=>{
    const timesheet=reports.get(id(p));
    if(!timesheet?.length) throw new Error('report-missing');
    const seen=new Set();
    const rows=timesheet.map(row=>{
      const date=reportDate(row.date);
      if(!date||date<range.from||date>range.to||seen.has(date)) throw new Error('report-date');
      seen.add(date);
      const values=fields.map(k=>minutes(row[k]));
      if(values[0]===null) throw new Error('report-hours');
      return [date,...values];
    }).sort((x,y)=>x[0].localeCompare(y[0]));
    const [,start]=dateValue(range.from), [,end]=dateValue(range.to);
    if(rows.length!==1+(end-start)/DAY || rows.some((row,i)=>row[0]!==jalali(new Date(start+i*DAY)))) throw new Error('report-incomplete');
    return {name:(p.first_name+' '+p.last_name).slice(0,115), code:String(p.personnel_code??'').slice(0,60), rows};
  });
}
const WORK = new Map([['entrance',new Set(['entrance','project_entrance'])], ['add_work',new Set(['add_work'])]]);
function label(s) { return String(s??'').normalize('NFKC').replace(/ي/g,'ی').replace(/ك/g,'ک').replace(/[\u200c\s]+/g,' ').trim(); }
export function workTypes(config, configured) {
  const all=new Map(), collisions=new Set();
  for(const category of config) for(const item of category.category_items??[]) {
    if(all.has(item.enName)) collisions.add(item.enName);
    all.set(item.enName,{category:category.category_enName,titles:new Set([item.fa_name,...(item.configs??[]).filter(x=>x.is_active===true).map(x=>x.fa_name)].filter(Boolean).map(label)),
      active:(item.configs??[]).some(x=>x.is_active===true&&x.enName===item.enName)});
  }
  return configured.map(code=>{
    const type=all.get(code);
    if(!type || collisions.has(code) || !type.active || !type.titles.size || !WORK.get(type.category)?.has(code) ||
       [...type.titles].some(x=>/مرخصی/.test(x))) throw new Error('unverified-category');
    return {...type,code};
  });
}
export function classify(requests, type, eligibleCodes) {
  const ids=new Set(), eligible=[], skipped=[];
  for(const r of requests) {
    const valid=typeof r.id==='string'&&r.id&&[0,'0'].includes(r.status)&&type.titles.has(label(r.title))&&
      eligibleCodes.has(String(r.person?.personnel_code))&&r.disable===false&&Array.isArray(r.work_flow)&&r.work_flow.length===0;
    if(typeof r.id==='string'&&ids.has(r.id)) throw new Error('duplicate-request');
    ids.add(r.id);
    (valid?eligible:skipped).push(r);
  }
  return {eligible,skipped};
}

export function periodDays(start,end) {
  const [,a]=dateValue(start),[,b]=dateValue(end);
  if(b<a)throw new Error('reverse-date');
  return (b-a)/DAY;
}
