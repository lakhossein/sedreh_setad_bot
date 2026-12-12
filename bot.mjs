// Compatibility entry point used by the existing service.
import {main} from './src/services/bot/main.mjs';
process.exitCode=await main();
