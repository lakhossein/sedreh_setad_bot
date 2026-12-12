// Compatibility entry point for the offline code-only release gate.
import {run} from './src/quality/code-cli.mjs';
process.exitCode=await run();
