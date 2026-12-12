// Compatibility entry point for existing automation and CLI use.
import {main} from './src/services/bridge/main.mjs';
process.exitCode=await main();
