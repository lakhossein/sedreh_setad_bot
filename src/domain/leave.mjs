// Report-only logic. No request approval controls or write operations are imported here.
import { jalali,normalize,TZ,periodDays } from './attendance.mjs';

const fold=s=>String(s??'').normalize('NFKC').replace(/[يى]/g,'ی').replace(/ك/g,'ک').replace(/\u200c/g,' ').replace(/\s+/gu,' ').trim();
const fa=s=>String(s).replace(/\d/g,n=>'۰۱۲۳۴۵۶۷۸۹'[Number(n)]);
const month=['فروردین','اردیبهشت','خرداد','تیر','مرداد','شهریور','مهر','آبان','آذر','دی','بهمن','اسفند'];
const KIND=/^مرخصی(?:\s|$|[(:])/u;
const dateTime=/^(1[34]\d\d)[\/-](0[1-9]|1[0-2])[\/-](0[1-9]|[12]\d|3[01])(?:\s+([01]\d|2[0-3]):([0-5]\d))?$/u;
export function duration(title,from,to) {
  const start=dateTime.exec(normalize(fold(from))), end=dateTime.exec(normalize(fold(to)));
  const token=fold(title);
  if(!start||!end||!KIND.test(token)) return 'مدت در پنل مشخص نیست';
  let days;
  try {days=periodDays(start.slice(1,4).join('/'),end.slice(1,4).join('/'));}
  catch {return 'مدت در پنل مشخص نیست';}
  if(token.includes('روزانه')) return fa(days+1)+' روز تقویمی';
  if(token.includes('ساعتی') && start[4]!==undefined&&end[4]!==undefined){
    const mins=days*1440+Number(end[4])*60+Number(end[5])-Number(start[4])*60-Number(start[5]);
    if(mins<=0)return 'مدت در پنل مشخص نیست';
    const h=Math.floor(mins/60),m=mins%60;
    return [h?fa(h)+' ساعت':'',m?fa(m)+' دقیقه':''].filter(Boolean).join(' و ');
  }
  return 'مدت در پنل مشخص نیست';
}
export function leaveReport(doc, now=new Date()) {
  if(doc?.status!=='در دست بررسی'||doc?.company!=='دفتر مرکزی ویراپردازان سدره'||
     doc?.complete!==true||!Array.isArray(doc.rows)||doc.rows.length>500)throw new Error('unverified-snapshot');
  const seen=new Set();
  const [yy,mm,dd]=jalali(now).split('/');
  const clock=new Intl.DateTimeFormat('en-GB',{timeZone:TZ,hourCycle:'h23',hour:'2-digit',minute:'2-digit'}).format(now);
  const title='گزارش درخواست‌های مرخصی | '+fa(Number(dd))+' '+month[Number(mm)-1]+' '+fa(yy);
  const items=[];
  for(const row of doc.rows){
    const name=fold(row.name),kind=fold(row.title),id=String(row.id??'');
    if(!/^[a-zA-Z0-9_-]{1,100}$/.test(id)||seen.has(id))throw new Error('invalid-row-id');
    seen.add(id);
    if(!KIND.test(kind))continue;
    if(!name||name.length>120||kind.length>120)throw new Error('invalid-person-or-type');
    const start=fold(row.from),end=fold(row.to);
    const dates=[start,end].filter((s,i,a)=>s&&a.indexOf(s)===i&&dateTime.test(normalize(s)));
    const displayKind=kind.includes('ساعتی')?'مرخصی ساعتی':kind.includes('روزانه')?'مرخصی روزانه':'مرخصی';
    items.push({name,kind:displayKind,dates,duration:duration(kind,start,end)});
  }
  const intro=title+'\nزمان تهیه: '+[yy,mm,dd].join('-')+' '+clock+' (تهران)\nدرخواست‌های مرخصیِ در دست بررسی در بازهٔ پنل: '+fa(items.length)+'\nهیچ درخواستی از نوع مرخصی تغییر نکرد.';
  const lines=items.map((p,i)=>fa(i+1)+'. '+p.name+' | '+p.kind+' | '+p.duration+(p.dates.length?' | '+p.dates.join(' تا '):''));
  const messages=[];
  let more=[];
  for(const line of lines) {
    if([intro,...more,line].join('\n').length>3000){messages.push(more);more=[];}
    more.push(line);
  }
  messages.push(more);
  return {items,messages:messages.map((ls,i)=>intro+(messages.length>1?'\nبخش '+fa(i+1)+' از '+fa(messages.length):'')+(ls.length?'\n\n'+ls.join('\n'):'')),count:items.length};
}
