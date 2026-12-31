// Google Sheet («ساعات کاری نیم سال دوم 1405 سدره») row logic for the
// staff-assistant prompt, clauses 4-7. Pure functions only: the scheduled
// agent performs the actual Sheets CLI append/update and read-back, and
// records {request/letter id -> tab + row} in private state for dedupe.
// Structure verified live 2026-12-31; see docs/google-sheet.fa.md.
export const SHEET_ID='1CLAbdaz0f81vBr2O9-vO5rELDIlmn1xTyySz9hwomWs';
export const MONTHS=['فروردین','اردیبهشت','خرداد','تیر','مرداد','شهریور',
  'مهر','آبان','آذر','دی','بهمن','اسفند'];
export const LEAVE_HEADER_ROW=5;
export const LEAVE_HEADERS=['نام','نام خانوادگی','تاریخ','روز','ساعت','بابت',
  'موضوع','نامه\nمیزیتو','ثبت فینتو','وضعیت درخواست'];
export const LEAVE_SUBJECTS=['مرخصی استحقاقی','مرخصی استعلاجی',
  'مرخصی بدون حقوق','دورکاری'];
export const LEAVE_STATUSES=['تایید','عدم تایید','در انتظار'];
export const TICK='✔', CROSS='🅧';
export const PROGRAM_HEADER_ROW=5;
export const PROGRAM_DAYS=['شنبه','یکشنبه','دوشنبه','سه شنبه','چهارشنبه','پنجشنبه'];
export const PROGRAM_TAIL=['مجموع','تایید کننده','وضعیت تایید','وضعیت فینتو',
  'وضعیت برنامه','توضیحات'];
export const PROGRAM_APPROVAL=['در انتظار','تایید شده','رد شده'];
export const PROGRAM_FINTO=['در انتظار','ثبت شده'];
export const PROGRAM_CHANGE=['مشابه ماه قبل','تغییر جزئی','تغییر زیاد'];
const WEEKDAYS=['یکشنبه','دوشنبه','سه شنبه','چهارشنبه','پنجشنبه','جمعه','شنبه'];

// Tab titles exactly as they exist: leave tabs use a space before «ماه»
// («مرخصی دی ماه 1405»), program tabs use ZWNJ («برنامه دی‌ماه 1405»);
// مهر/آذر program tabs have no ZWNJ («برنامه مهرماه 1405»).
export function leaveTab(year,month){
  const name=MONTHS[month-1];
  // Live spelling: مهرماه/آذرماه joined, آبان‌ماه ZWNJ, دی ماه spaced.
  const joined=['مهر','آذر'].includes(name)?`${name}ماه`
    :name==='دی'?`${name} ماه`:`${name}‌ماه`;
  return `مرخصی ${joined} ${year}`;
}
export function programTab(year,month){
  const name=MONTHS[month-1];
  return `برنامه ${name}${['مهر','آذر'].includes(name)?'':'‌'}ماه ${year}`;
}
export function nextMonth(year,month){
  return month===12?{year:year+1,month:1}:{year,month:month+1};
}
// Jalali date string '1405/10/09' -> {year,month,day} or null.
export function parseJalali(s){
  const m=/^(\d{4})\/(\d{2})\/(\d{2})$/.exec(String(s??'').trim());
  if(!m)return null;
  const [year,month,day]=m.slice(1).map(Number);
  return month>=1&&month<=12&&day>=1&&day<=31?{year,month,day}:null;
}
// Weekday name for a Jalali date, via the Tehran calendar conversion the
// rest of the bot uses (Intl fa-IR). Returns null on invalid input.
export function jalaliWeekday(s){
  const p=parseJalali(s); if(!p)return null;
  // Anchor: 1405/10/09 = 2026-12-30 (Wednesday). Convert by day offset
  // using the Jalali month lengths of a non-leap year; 1405 is not leap,
  // and this only labels rows near the current period.
  const lengths=[31,31,31,31,31,31,30,30,30,30,30,29];
  const ordinal=(y,mo,d)=>{
    let n=(y-1405)*365;
    for(let i=0;i<mo-1;i++)n+=lengths[i];
    return n+d;
  };
  const diff=ordinal(p.year,p.month,p.day)-ordinal(1405,10,9);
  return WEEKDAYS[((3+diff)%7+7)%7]; // 2026-12-30 was Wednesday (index 3)
}
export function splitName(full){
  const parts=String(full??'').trim().split(/\s+/).filter(Boolean);
  if(parts.length<2)return{first:parts[0]??'',last:''};
  // Compound first names in the roster (علیرضا، محمد، سید علیرضا) stay in
  // «نام»; everything after the first token is the family name, matching
  // existing rows (e.g. نام=علیرضا، نام خانوادگی=فلاح حسینی).
  if(parts[0]==='سید'&&parts.length>2)
    return{first:parts.slice(0,2).join(' '),last:parts.slice(2).join(' ')};
  return{first:parts[0],last:parts.slice(1).join(' ')};
}
// One leave/remote row, columns A..J of the leave tab.
// status: تایید|عدم تایید|در انتظار; letter/finto ticks: ✔ or 🅧.
export function leaveRow({name,date,hours='تمام وقت',reason='-',subject,
    letter=false,finto=false,status='در انتظار'}){
  if(!LEAVE_SUBJECTS.includes(subject))throw new Error('invalid-leave-subject');
  if(!LEAVE_STATUSES.includes(status))throw new Error('invalid-leave-status');
  const p=parseJalali(date); if(!p)throw new Error('invalid-leave-date');
  const {first,last}=splitName(name);
  return {tab:leaveTab(p.year,p.month),
    values:[first,last,date,jalaliWeekday(date),hours,reason||'-',subject,
      letter?TICK:CROSS,finto?TICK:CROSS,status]};
}
// Cell updates after a manager decision / Finto outcome on an existing row.
// Finto error keeps the tick open (🅧) and the status untouched.
export function leaveDecisionUpdate({row,approved,fintoOk=null}){
  const updates=[{range:`J${row}`,values:[[approved?'تایید':'عدم تایید']]}];
  if(fintoOk!==null)updates.push({range:`I${row}`,values:[[fintoOk?TICK:CROSS]]});
  return updates;
}
// Program-tab row for one person: A..C identity, D..U six days of
// start/ــ/end, V total formula, W..AA approval tail.
// days: [{start:'9:00',end:'17:00'}|null x6] Saturday..Thursday.
export function programRow({unit,name,title,days,row,approver='-',
    approval='در انتظار',finto='در انتظار',change='مشابه ماه قبل',note=''}){
  if(!Array.isArray(days)||days.length!==6)throw new Error('invalid-program-days');
  if(!PROGRAM_APPROVAL.includes(approval))throw new Error('invalid-program-approval');
  if(!PROGRAM_FINTO.includes(finto))throw new Error('invalid-program-finto');
  if(!PROGRAM_CHANGE.includes(change))throw new Error('invalid-program-change');
  const cells=[unit,name,title];
  for(const d of days){
    if(!d){cells.push('','','');continue;}
    const col=String.fromCharCode(68+cells.length-3); // D=68 for first day start
    cells.push(d.start,` =IF(ISNUMBER(${col}${row}),"ــ","")`.trim(),d.end);
  }
  cells.push(`=IF(ISBLANK(B${row}),"", (F${row}-D${row})+(I${row}-G${row})+(L${row}-J${row})+(O${row}-M${row})+(R${row}-P${row})+(U${row}-S${row}))`,
    approver,approval,finto,change,note);
  return cells;
}
// Skeleton values for a fresh month's tabs, mirroring the existing tabs:
// title rows 1-3, header row 5. Formatting/validation is copied by the
// agent from the previous month's tab (duplicateSheet) when creating.
export function leaveTabSkeleton(year,month){
  return [[' ','','به نام خدا'],[],['','','وضعیت مرخصی و دورکاری‌های شرکت ویراپردازان سدره'],[],
    LEAVE_HEADERS];
}
export function programTabSkeleton(year,month){
  const header=['واحد','نام و نام خانوادگی','سمت شغلی'];
  for(const d of PROGRAM_DAYS)header.push(d,'','');
  header.push(...PROGRAM_TAIL);
  return [['.','','به نام خدا'],[],
    ['','',`برنامه ساعات کاری «${MONTHS[month-1]}‌ماه ${year}»`],[],header];
}
