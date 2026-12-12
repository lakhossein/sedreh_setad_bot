import {fileURLToPath} from 'node:url';

export const repoRoot=fileURLToPath(new URL('../../',import.meta.url));
export const reportWorker=file=>fileURLToPath(new URL('../workers/reports/'+file,import.meta.url));
export const approvalWorker=fileURLToPath(new URL('../workers/approval/approve.py',import.meta.url));
