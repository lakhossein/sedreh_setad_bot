import {dateValue,TZ} from '../../domain/attendance.mjs';

const dateFormat=new Intl.DateTimeFormat('fa-IR-u-ca-persian',{timeZone:TZ,
 weekday:'long',day:'numeric',month:'long',year:'numeric'});
const digits=s=>s.replace(/\d/g,n=>'۰۱۲۳۴۵۶۷۸۹'[Number(n)]);
const entities={'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
const escape=s=>s.replace(/[&<>"']/g,c=>entities[c]);
function dateLabel(date){
 const parts=Object.fromEntries(dateFormat.formatToParts(new Date(dateValue(date)[1]))
  .map(({type,value})=>[type,value]));
 return [parts.weekday.replace('پنجشنبه','پنج‌شنبه'),parts.day,parts.month,parts.year].join(' ');
}
const timeLabel=t=>digits(t);
const label=(day,time)=>[dateLabel(day),time&&'ساعت '+timeLabel(time)].filter(Boolean).join('، ');
const address=(name,prefix)=>[prefix,name].filter(Boolean).join(' ');

export function leaveLetter({item,balance,days,registeredAt,employeeHonorific,managerName,managerHonorific}){
 const [start,fromTime]=item.from.split(' '),[end,toTime]=item.to.split(' ');
 const summary=start===end
  ? (fromTime&&toTime ? dateLabel(start)+' از ساعت '+timeLabel(fromTime)+' تا '+timeLabel(toTime)
    : label(start,fromTime||toTime))
  : label(start,fromTime)+' تا '+label(end,toTime);
 const length=item.duration==='۱ روز تقویمی'?'یک روز کامل':
  item.duration==='مدت در پنل مشخص نیست'?'':item.duration;
 const registeredDay=registeredAt.slice(0,10), registeredTime=registeredAt.slice(11);
 const intro=address(item.person.name,employeeHonorific)+' برای '+summary+' درخواست '+item.title+
  (length?' ('+length+')':'')+' دارند.';
 const notice=days.length===0?'':(start===end
  ? 'لازم به ذکر است در همین تاریخ در فینتو تردد ثبت شده است.'
  : 'لازم به ذکر است در این تاریخ‌ها در فینتو تردد ثبت شده است: '+days.map(dateLabel).join('، ')+'.')+
   ' '+address(item.person.name,employeeHonorific)+'، لطفاً مغایرت تردد و مرخصی '+(start===end?'آن روز':'این روزها')+' را بررسی و در صورت نیاز اصلاح کنید.';
 const lines=['سلام وقت بخیر.',intro,
  'زمان ثبت درخواست در فینتو: '+(registeredDay===start?'':dateLabel(registeredDay)+'، ')+timeLabel(registeredTime)+'.',
  'ماندهٔ مرخصی استحقاقی سالانه ایشان: '+balance.remaining+'.',
  notice,address(managerName,managerHonorific)+'، لطفاً درخواست ایشان را تعیین وضعیت (تایید / رد) فرمایید.'];
 return {subject:'درخواست '+item.title+' | '+item.person.name,
  body:lines.filter(Boolean).join('\n\n'),
  bodyHtml:lines.map((line,i)=>line?'<p dir="rtl">'+(i===1?'<strong>'+escape(line)+'</strong>':escape(line))+'</p>':'').join('')};
}
