import {benchmark} from './performance.mjs';
try{
 const samples=Number(process.argv[2]??25);
 const report=await benchmark({samples,delay:0});
 const ordered=group=>Object.entries(group).map(([route,metrics])=>({route,...metrics})).sort((a,b)=>b.max-a.max);
 const out={samples,deadline_ms:report.deadline_ms,pass:report.pass,
  methodology:'Offline code-only timings: actual app logic and temporary SQLite with dummy Bale I/O. No network or real export execution. Not an end-to-end release test.',
  instant:ordered(report.instant),receipts_only:ordered(report.receipt),checks:report.checks};
 console.log(JSON.stringify(out,null,2));
 if(!report.pass)process.exitCode=1;
}catch(e){console.error(e.message);process.exitCode=1;}
