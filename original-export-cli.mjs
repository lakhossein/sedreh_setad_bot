// Compatibility entry point for existing automation and CLI use.
import {main} from './src/services/exports/main.mjs';
process.exitCode=await main();
