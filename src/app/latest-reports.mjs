import { readFileSync,readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import {stamp,snapshotTime} from '../domain/report-range.mjs';
import { TZ,jalali } from '../domain/attendance.mjs';
import {fa} from '../domain/fa.mjs';
import {escape,heading,label,sections} from '../domain/format.mjs';
function clamp(lines,heading){
 const all=[];let batch=heading;
 for(const line of lines){
  if((batch+'\n'+line).length>3100){all.push(batch);batch=heading;}
  batch+='\n'+line;
 }
 all.push(batch);
 return all;
}
export function latestProvider(state,cache) {
 return function read(kind){
  if(cache&&kind==='recent'){
    const r=cache.approval();
    return r?[sections(escape(r.data.text),label('زمان ثبت این گزارش',stamp(r.captured)))]:[];
  }
  if(cache&&kind==='leave'){
    const r=cache.leave();
    if(!r)return [];
    const window=r.range?.from?'\n'+label('بازهٔ بررسی',fa(r.range.from)+' تا '+fa(r.range.to)):'';
    const header=sections(heading('آخرین گزارش مرخصی'),
      snapshotTime(r.captured)+window+'\n'+label('درخواست‌های معلق',fa(r.data.count))+'\nاین گزارش فقط خواندنی است.');
    return clamp(r.data.items.map((p,i)=>fa(i+1)+'. '+escape(p.name)+' | '+escape(p.duration)+
     (p.dates?.length?' | '+escape(p.dates.slice(0,2).join(' تا ')):'')) ,header);
  }
  if(kind==='recent'){
    try{
      const r=JSON.parse(readFileSync(resolve(state,'approval-latest.json'),'utf8'));
      if(r.status!=='confirmed'||typeof r.text!=='string'||!r.text.trim()||r.text.length>3000)return [];
      return [escape(r.text)];
    } catch{return [];}
  }
  if(kind==='leave'){
   try{
    const path=resolve(state,'leave-reports');
    const reports=readdirSync(path).filter(x=>/^(?:manual-)?\d{4}-\d{2}-\d{2}-(?:10|12|14|21|\d{4})\.json$/.test(x))
       .map(x=>JSON.parse(readFileSync(resolve(path,x),'utf8')))
       .filter(x=>x.status==='confirmed'&&Array.isArray(x.items)&&x.count===x.items.length&&x.items.length<=500&&
           Number.isFinite(Date.parse(x.created)))
       .sort((a,b)=>Date.parse(b.created)-Date.parse(a.created));
    const r=reports[0];
    if(!r)return [];
    const d=new Date(r.created);
    const when=jalali(d)+' '+new Intl.DateTimeFormat('en-GB',{timeZone:TZ,hourCycle:'h23',hour:'2-digit',minute:'2-digit'}).format(d);
    const header=sections(heading('آخرین گزارش مرخصی | '+fa(when)+' (تهران)'),
      label('درخواست‌های معلق',fa(r.count))+'\nاین گزارش فقط خواندنی است.');
    return clamp(r.items.map((p,i)=>fa(i+1)+'. '+escape(String(p.name).slice(0,120))+' | '+escape(String(p.duration).slice(0,100))+
     (Array.isArray(p.dates)&&p.dates.length?' | '+escape(p.dates.slice(0,2).join(' تا ').slice(0,80)):'')) ,header);
   }catch{return [];}
  }
  return [];
 };
}
