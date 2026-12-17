import {planPersonnelHours} from '../personnel-hours/main.mjs';

const reminderAt = '09:00';

/** Background-only. The release process must supply an independently verified live adapter bundle. */
export function makeMizitoJobs({hours, leave, leaveIds, writesEnabled = false, log = console} = {}) {
  if (!writesEnabled) return () => {};
  if (typeof hours !== 'function' || typeof leaveIds !== 'function' ||
      typeof leave?.open !== 'function' || typeof leave?.review !== 'function')
    throw new Error('verified-mizito-release-adapters-required');

  let hoursJob, leaveJob, lastHoursKey, lastMinute, lastLeaveTick = -Infinity;
  return now => {
    const instant = +now;
    const minute = Math.floor(instant / 60_000);
    if (minute !== lastMinute && !hoursJob) {
      lastMinute = minute;
      // Planning and all adapters run outside the foreground dispatch.
      hoursJob = Promise.resolve().then(() => {
        const options = {reminderAt};
        const [slot] = planPersonnelHours(instant, options);
        if (!slot || slot.key === lastHoursKey) return;
        lastHoursKey = slot.key;
        return hours(instant, options);
      }).catch(() => log.error('Personnel-hours run could not finish.'))
        .finally(() => { hoursJob = undefined; });
    }
    if (!leaveJob && +now - lastLeaveTick >= 5 * 60_000) {
      lastLeaveTick = +now;
      leaveJob = Promise.resolve().then(async () => {
        const found = await leaveIds();
        if (found?.verified !== true || found.complete !== true ||
            !Array.isArray(found.ids) || found.ids.length > 1000 ||
            found.ids.some(id => typeof id !== 'string' || !id) ||
            new Set(found.ids).size !== found.ids.length) return;
        for (const id of found.ids) {
          try {
            const phase = await leave.open(id);
            if (phase !== 'not-actionable') await leave.review(id);
          } catch { log.error('Leave item needs verification; no automatic resubmission.'); }
        }
      }).catch(() => log.error('Leave queue could not be read.'))
        .finally(() => { leaveJob = undefined; });
    }
  };
}
