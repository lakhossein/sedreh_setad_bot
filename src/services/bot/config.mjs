import {resolve} from 'node:path';
import {repoRoot} from '../../runtime/locations.mjs';

function int(value,min,max) {
  const n=Number(value);
  if(!Number.isSafeInteger(n)||n<min||n>max)throw new Error('config-number');
  return n;
}

export function botConfig(env) {
  if(!/^[1-9]\d{1,19}$/.test(env.BALE_OWNER_ID??''))throw new Error('BALE_OWNER_ID');
  // Additional managers with the same menu/report access as the owner.
  // Scheduled notifications and queued fresh downloads still go to the owner.
  const extra=(env.BALE_MANAGER_IDS??'').split(',').map(x=>x.trim()).filter(Boolean);
  if(extra.some(id=>!/^[1-9]\d{1,19}$/.test(id)))throw new Error('BALE_MANAGER_IDS');
  const managers=Object.freeze([...new Set([env.BALE_OWNER_ID,...extra])]);
  const live=env.APPROVAL_MODE==='browser';
  if(live&&(!env.FINTO_UI_CONFIG||!env.FINTO_UI_SESSION))throw new Error('browser-config');
  if(env.FINTO_CACHE_MODE&&!['inline','external'].includes(env.FINTO_CACHE_MODE))
    throw new Error('FINTO_CACHE_MODE');
  return Object.freeze({
    owner:env.BALE_OWNER_ID, managers, folder:resolve(env.STATE_DIR||resolve(repoRoot,'state')), live,
    python:env.PDF_PYTHON||'/usr/bin/python3', browserPython:env.BROWSER_PYTHON||'python3',
    bridge:env.MUSE_BRIDGE==='queue'||env.DOT_BRIDGE==='queue', projectReports:env.FINTO_PROJECT_REPORTS!=='off', innerCache:env.FINTO_CACHE_MODE!=='external',
    innerScan:env.FINTO_SCAN_MODE!=='external',
    configured:[...new Set((env.FINTO_WORK_TYPES||'entrance').split(',').map(x=>x.trim()).filter(Boolean))],
    lookback:int(env.FINTO_LOOKBACK_DAYS||31,1,93),max:int(env.MAX_APPROVALS||20,1,100),
  });
}
