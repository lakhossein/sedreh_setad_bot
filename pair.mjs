// Compatibility entry point for existing automation and CLI use.
import {main} from './src/services/operator/pair.mjs';
process.exitCode=await main();
