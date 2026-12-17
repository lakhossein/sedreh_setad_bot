// Local handoff only: no browser execution, Finto HTTP calls or Bale delivery.
import {runOperator} from './src/services/leave-decisions/operator-cli.mjs';
process.exitCode=await runOperator();
