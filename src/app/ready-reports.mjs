import {reports,selectReport} from '../domain/report-catalog.mjs';
import {validRange,stamp} from '../domain/report-range.mjs';

const readyCodes=Object.freeze({a:'attendance',p:'performance',m:'vacation-report',y:'vacation-details',j:'project-report',i:'incomplete'});
const shortNames={a:'تردد پرسنل',p:'کارکرد',m:'مرخصی شرکت',y:'ریز سالانهٔ مرخصی',j:'تردد پروژه',i:'تردد ناقص'};
const kb=(...buttons)=>({inline_keyboard:buttons.map(([text,id])=>[{text,callback_data:'v4:'+id}])});
const back=['خروجی‌های فینتو','catalog'];

export function readyCode(data) {
  if(data==='v4:ready')return 'menu';
  const code=/^v4:rd:([apmyji])$/.exec(data??'')?.[1];
  return code??null;
}
export function readyMenu({projectReports=true}={}) {
  return {text:'خروجی‌های آمادهٔ فینتو\nآخرین نسخهٔ ذخیره‌شده با بازه و زمان برداشت ارسال می‌شود.',kb:kb(
    ...Object.keys(readyCodes).filter(x=>projectReports||x!=='j').map(code=>[shortNames[code],'rd:'+code]),back
  )};
}
export function latestOriginal(originals,code) {
  const kind=readyCodes[code];
  if(!originals||!kind||kind==='incomplete')return null;
  const cutoff=originals.now()-7*86_400_000;
  if (kind==='attendance') {
    const row=originals.db.prepare('SELECT range_key FROM files WHERE captured>=? ORDER BY captured DESC LIMIT 1').get(cutoff);
    if(!row)return null;
    const [from,to]=row.range_key.split(':');
    return {range:validRange({from,to})};
  }
  const row=originals.db.prepare("SELECT selection FROM catalog_files WHERE captured>=? AND json_extract(selection,'$.kind')=? ORDER BY captured DESC LIMIT 1").get(cutoff,kind);
  if(!row||!Object.hasOwn(reports,kind))return null;
  return {spec:selectReport(JSON.parse(row.selection))};
}
export function incompleteView(snapshot) {
  if(!snapshot)return {text:'هنوز گزارش تأییدشدهٔ تردد ناقص ذخیره نشده است.',kb:kb(back)};
  const {from,to}=validRange(snapshot.range);
  const header='تردد ناقص | '+from+' تا '+to+'\nزمان برداشت: '+stamp(snapshot.captured);
  const rows=snapshot.data?.people;
  if(!Array.isArray(rows)||rows.length>150)throw new Error('invalid-incomplete-snapshot');
  const lines=rows.map(p=>p.name+' | '+p.dates.join('، '));
  const parts=[header];
  for(const line of lines) {
    if(parts.at(-1).length+line.length+1>3000) parts.push(header);
    parts[parts.length-1]+='\n'+line;
  }
  if(!lines.length) parts[0]+='\nدر این بازه تردد ناقص ثبت نشده است.';
  return {parts,kb:kb(back)};
}
