import {jalali,TZ,parseRange,dateValue} from './attendance.mjs';
const pdate=/^1[34]\d\d\/\d{2}\/\d{2}$/;
export function stamp(t) {
 const d=new Date(t);
 return jalali(d).replaceAll('/','-')+' '+new Intl.DateTimeFormat('en-GB',{timeZone:TZ,hourCycle:'h23',hour:'2-digit',minute:'2-digit'}).format(d)+' تهران';
}
export const snapshotTime=t=>'زمان دریافت داده: '+stamp(t);
export function validRange(r){
 if(!pdate.test(r?.from)||!pdate.test(r?.to))throw new Error('bad-range');
 return parseRange(r.from+' '+r.to);
}


export const REPORT_SEGMENT_DAYS=93;
const DAY=86400000;
// A user's requested window is separate from a single verified vendor window.
export const parseReportRange=text=>parseRange(text,{maxDays:Infinity});
export function validReportRange(r){
 if(!pdate.test(r?.from)||!pdate.test(r?.to))throw new Error('bad-report-range');
 return parseReportRange(r.from+' '+r.to);
}
export function splitReportRange(range){
 const r=validReportRange(range);
 const [,first]=dateValue(r.from), [,last]=dateValue(r.to);
 const segments=[];
 for(let start=first;start<=last;start+=REPORT_SEGMENT_DAYS*DAY){
  const end=Math.min(last,start+(REPORT_SEGMENT_DAYS-1)*DAY);
  segments.push({from:jalali(new Date(start)),to:jalali(new Date(end))});
 }
 return segments;
}
