import {jalali,TZ,parseRange} from './attendance.mjs';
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
