// Compatibility entry point for the separate read-only Bale network diagnostic.
import {run} from './src/quality/bale-probe.mjs';
process.exitCode=await run();
