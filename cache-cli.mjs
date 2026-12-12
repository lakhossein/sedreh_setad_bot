// Compatibility entry point for existing automation and CLI use.
import {main} from './src/services/cache/main.mjs';
process.exitCode=await main();
