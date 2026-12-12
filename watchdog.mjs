import {runWatchdog} from './src/services/ops/watchdog.mjs';
process.exitCode=await runWatchdog();
