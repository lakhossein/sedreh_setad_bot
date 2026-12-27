import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {Bale} from '../../adapters/bale/client.mjs';
import {jalali,dateValue,minutes} from '../../domain/attendance.mjs';
export const DAY=86400000;
export {fa} from '../../domain/fa.mjs';
export {escape,heading,label,sections} from '../../domain/format.mjs';
export const faDate=s=>fa(String(s).replaceAll('-','/'));
export const hm=min=>fa(Math.floor(min/60))+':'+fa(String(min%60).padStart(2,'0'));
export function loadMapping(env){
  return JSON.parse(readFileSync(resolve(env.STATE_DIR,'mizito-mapping.json'),'utf8'));
}
function managerIds(env){
  return [...new Set([env.BALE_OWNER_ID,...(env.BALE_MANAGER_IDS??'').split(',').map(x=>x.trim()).filter(Boolean)])];
}
export async function sendManagers(env,text){
  const bale=new Bale(env.BALE_TOKEN);
  for(const id of managerIds(env))await bale.send(id,text);
}
// Jalali month range offset from the current Tehran month (0=current,-1=previous).
export function jalaliMonth(offset=0,now=new Date()){
  const [y,m]=jalali(now).split('/').map(Number);
  const total=y*12+(m-1)+offset, ny=Math.floor(total/12), nm=total%12+1;
  const from=`${ny}/${String(nm).padStart(2,'0')}/01`;
  const nextTotal=total+1, fy=Math.floor(nextTotal/12), fm=nextTotal%12+1;
  const to=jalali(new Date(dateValue(`${fy}/${String(fm).padStart(2,'0')}/01`)[1]-DAY));
  return {from,to,year:ny,month:nm};
}
const unitOf=member=>member.manager??member.name;
export function summarize(rows){
  let duty=0,present=0,absent=0,overtime=0,leave=0,incomplete=0;
  for(const row of rows??[]){
    const d=minutes(row.shift_duty_time)??0;
    if(d>0)duty++;
    present+=minutes(row.present_time)??0;
    absent+=minutes(row.absent_time)??0;
    overtime+=minutes(row.total_add_work_time)??0;
    if((minutes(row.vacation_time)??0)+(minutes(row.sick_leave_time)??0)>0)leave++;
    if((row.entrances??[]).some(e=>Boolean(e.enter)!==Boolean(e.exit)))incomplete++;
  }
  return {duty,present,absent,overtime,leave,incomplete};
}
export async function unitSummaries(finto,map,range){
  const members=map.members.filter(m=>m.finto_person_id);
  const records=await finto.timesheet(range,members.map(m=>m.finto_person_id));
  const byId=new Map(records.map(r=>[r.person_id,r.timesheet]));
  const units=new Map();
  for(const member of members){
    const unit=unitOf(member);
    if(!units.has(unit))units.set(unit,{people:0,duty:0,present:0,absent:0,overtime:0,leave:0,incomplete:0});
    const u=units.get(unit), s=summarize(byId.get(member.finto_person_id));
    u.people++;for(const k of Object.keys(s))u[k]+=s[k];
  }
  return units;
}
