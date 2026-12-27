import {heading,label,sections} from '../domain/format.mjs';
import {shortWindow,workTypes,classify} from '../domain/attendance.mjs';

export function makeAttendanceScan({bale,finto,owner,approver,remember,attempted,configured,lookback=31,max=20}) {
  return async function scan(date) {
      const range=shortWindow(date,lookback);
      let scan;
      try {
        const [cat,people,groups]=await Promise.all([finto.config(),finto.persons(true),finto.groups()]);
        const enabled=workTypes(cat,configured);
        if(!enabled.length) throw new Error('no-verified-types');
        const codes=new Set(people.filter(p=>p.is_active===true&&p.personnel_code).map(p=>String(p.personnel_code)));
        const gids=groups.map(g=>g.id);
        if(gids.some(g=>typeof g!=='string'||!g)) throw new Error('invalid-group');
        const seen=new Set(), candidates=[];
        let skipped=0,total=0;
        for(const type of enabled) {
          const rs=codes.size?await finto.requests(range,type.code,gids,[...codes]):[];
          total+=rs.length;
          for(const r of rs) {
            if(!r?.id||seen.has(r.id)) throw new Error('cross-type-duplicate');
            seen.add(r.id);
          }
          const {eligible,skipped:ignored}=classify(rs,type,codes);
          for(const r of eligible) candidates.push({r,type});
          skipped+=ignored.length;
        }
        scan={skipped,total,candidates,codes,gids};
      } catch {
        await bale.send(owner,'بررسی فینتو تکمیل نشد. فهرست درخواست‌ها یا نوع آن‌ها قابل‌تأیید نبود؛ هیچ درخواستی تغییر نکرد.');
        return;
      }
      let approved=0,unknown=0,knownSkipped=0;
      let status = approver ? '' : '\nحالت آزمایشی است؛ هیچ درخواستی تغییر نکرد.';
      if(approver && scan.candidates.length>max) {
        status='\nتعداد از سقف مجاز هر نوبت بالاتر بود؛ هیچ موردی تغییر نکرد.';
      } else if(approver) for(const {r,type} of scan.candidates){
        if(attempted(r.id)){knownSkipped++;continue;}
        // Verify current type, pending state, identity and lack of hierarchy on Finto
        // before handing the request to the browser for independent live checks.
        try{
          const fresh=await finto.requests(range,type.code,scan.gids,[String(r.person.personnel_code)]);
          const hit=classify(fresh,type,scan.codes).eligible.filter(x=>x.id===r.id && x.title===r.title &&
            x.person.id===r.person.id && String(x.person.personnel_code)===String(r.person.personnel_code));
          if(hit.length!==1) {knownSkipped++; continue;}
        }catch{status='\nبازبینی قبل از تأیید کامل نشد؛ ادامه متوقف شد.';break;}
        try{
          remember(r.id);
          if(await approver(r)!==true) throw new Error('unverified-approval');
          approved++;
        }catch{
          unknown++;status='\nنتیجهٔ یک مورد نیاز به بررسی دستی دارد. ربات آن را تکرار نمی‌کند و این نوبت را متوقف کرده است.';break;
        }
      }
      await bale.send(owner,sections(heading(`خلاصهٔ فینتو | ${range.from} تا ${range.to}`),
        `${label('در فهرست',scan.total)} | ${label('واجد شرایط',scan.candidates.length)}\n${label('تأیید قطعی',approved)} | ${label('نیازمند بررسی یا تغییر نکرده',scan.skipped+knownSkipped+unknown)}${status}\nمرخصی‌ها تغییر نکردند.`));
  };
}
