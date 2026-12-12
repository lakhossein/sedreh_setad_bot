import {benchmark} from './response-performance.mjs';
import {isEntryPoint} from '../runtime/entrypoint.mjs';

export async function run({args=process.argv.slice(2),io=console}={}){
  try{
    const samples=Number(args[0]??25), report=await benchmark({samples,delay:0});
    const ordered=group=>Object.entries(group).map(([route,metrics])=>({route,...metrics})).sort((a,b)=>b.max-a.max);
    const result={samples,deadline_ms:report.deadline_ms,pass:report.pass,
      methodology:'Offline code-only timings: actual app logic and temporary SQLite with dummy Bale I/O. No network or export execution. Long requests are measured to their receipt only.',
      instant:ordered(report.instant),receipts_only:ordered(report.receipt),checks:report.checks};
    io.log(JSON.stringify(result,null,2));
    return report.pass?0:1;
  }catch(e){io.error(e.message);return 1;}
}

if(isEntryPoint(import.meta.url))process.exitCode=await run();
