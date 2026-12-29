import {TZ, jalali, dateValue} from '../../domain/attendance.mjs';

const dayMs = 86_400_000;
const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ, hourCycle: 'h23', hour: '2-digit', minute: '2-digit',
});
const tag = '#بات_ستاد_سدره';
const hourPattern = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
const id = value => typeof value === 'string' && value.trim() === value &&
  value.length > 0 && value.length <= 128 && !/[\p{C}\s]/u.test(value);
const persian = text => text.replace(/[0-9]/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]);
const before = (date, days) => jalali(new Date(dateValue(date)[1] - days * dayMs));
const sameRange = (a, b) => a?.from === b.from && a?.to === b.to;

// The caller supplies the exact scheduled instant, not the wake time of a late worker.
export function planPersonnelHours(instant, {reminderAt = null, reminderLookback = 31} = {}) {
  const time = new Date(instant);
  if (instant === null || !Number.isFinite(+time) ||
      (reminderAt !== null && !hourPattern.test(reminderAt)) ||
      !Number.isSafeInteger(reminderLookback) || reminderLookback < 1 || reminderLookback > 93) {
    throw new Error('invalid-personnel-hours-schedule');
  }
  const today = jalali(time);
  const localClock = clock.format(time);
  const plans = [];
  const add = (kind, range) => plans.push({kind, range, key: `${kind}:${today}`, scheduledDate: today});
  if (localClock === '08:00' && today.endsWith('/16')) {
    add('mid-month', {from: today.slice(0, 8) + '01', to: today.slice(0, 8) + '15'});
  } else if (localClock === '08:00' && today.endsWith('/01')) {
    const to = before(today, 1);
    add('month-end', {from: to.slice(0, 8) + '01', to});
  }
  if (localClock === reminderAt) {
    add('missing-hours', {from: before(today, reminderLookback), to: before(today, 1)});
  }
  return plans;
}

function checkedDates(report, person, range) {
  if (!report || report.source !== 'finto' || report.complete !== true ||
      report.personId !== person.id || !sameRange(report.range, range) || !Array.isArray(report.rows)) {
    throw new Error('unverified-workday-report');
  }
  const [, start] = dateValue(range.from);
  const [, end] = dateValue(range.to);
  const days = (end - start) / dayMs + 1;
  if (report.rows.length !== days) throw new Error('incomplete-workday-report');
  const seen = new Set(), missing = [];
  for (const row of report.rows) {
    if (!row || typeof row.date !== 'string' || dateValue(row.date)[0] !== row.date ||
        row.date < range.from || row.date > range.to || seen.has(row.date) ||
        typeof row.requiredWorkday !== 'boolean' || typeof row.excused !== 'boolean' ||
        typeof row.entryRecorded !== 'boolean' || typeof row.exitRecorded !== 'boolean' ||
        typeof row.hoursSubmitted !== 'boolean') {
      throw new Error('invalid-workday-row');
    }
    seen.add(row.date);
    // One missing punch is a separate report, not evidence that no hours were recorded.
    if (row.requiredWorkday && !row.excused && !row.entryRecorded && !row.exitRecorded && !row.hoursSubmitted) {
      missing.push(row.date);
    }
  }
  return missing.sort();
}

function checkedFiles(result, person, range) {
  if (result?.source !== 'finto-official' || result.verified !== true || result.personId !== person.id ||
      !sameRange(result.range, range) || !Array.isArray(result.files) || result.files.length < 1 || result.files.length > 2) {
    throw new Error('unverified-official-exports');
  }
  const files = result.files.map(file => {
    if (!['pdf', 'xlsx'].includes(file?.format) || !id(file.artifactId)) throw new Error('invalid-export-artifact');
    return {format: file.format, artifactId: file.artifactId};
  });
  if (new Set(files.map(f => f.format)).size !== files.length || new Set(files.map(f => f.artifactId)).size !== files.length) {
    throw new Error('duplicate-export-artifact');
  }
  const pdf = files.find(f => f.format === 'pdf');
  if (!pdf) throw new Error('official-pdf-required');
  return [pdf];
}

function safeRoster(people) {
  if (!Array.isArray(people) || people.length === 0 || people.length > 1000 ||
      people.some(p => !id(p?.id) || typeof p.active !== 'boolean') ||
      new Set(people.map(p => p.id)).size !== people.length) throw new Error('unverified-personnel-roster');
  return people.filter(p => p.active).map(p => ({id: p.id}));
}

function validRecipient(recipient, person) {
  return recipient?.verified === true && recipient?.type === 'private' &&
    recipient.personId === person.id && id(recipient.conversationId) && id(recipient.mizitoUserId);
}

function reportMessage(plan) {
  const mid = plan.kind === 'mid-month';
  return `سلام روز بخیر\nساعات کاری${mid ? ' #بازبینی_میانه_ماه' : ''}\n${persian(plan.range.from)} تا ${persian(plan.range.to)}\n${tag}`;
}

function missingMessage(dates) {
  return `سلام وقت بخیر ساعات کاری مربوط به روزهای ${dates.map(persian).join('، ')} ثبت نشده است.\n${tag}`;
}

// Adapter contract: officialAttendance must use the original verified Finto exports
// and return opaque private artifact IDs, never recreated files. resolveRecipient
// uses an approved Finto/Mizito mapping, never guesses by display name. The Mizito
// sender must freshly verify the exact private recipient and confirm actual delivery.
export function makePersonnelHours({roster, resolveRecipient, officialAttendance, dailyStatus, sendPrivate, journal, companyCalendar}) {
  return async function run(scheduledInstant, options) {
    const planned = planPersonnelHours(scheduledInstant, options);
    const plans = [], calendarResults = [];
    for (const plan of planned) {
      if (plan.kind !== 'missing-hours') { plans.push(plan); continue; }
      let day;
      try { day = await companyCalendar?.(plan.scheduledDate); } catch { /* no verified calendar */ }
      const verified = day?.verified === true && day.date === plan.scheduledDate &&
        typeof day.workday === 'boolean';
      if (verified && day.workday) plans.push(plan);
      else calendarResults.push({kind: plan.kind, sent: 0, skipped: 0, unavailable: 0,
        uncertain: 0, calendar: verified ? 'closed' : 'unverified'});
    }
    if (!plans.length) return calendarResults;
    const people = safeRoster(await roster());
    const recipients = new Map();
    const seenChats = new Map(), seenUsers = new Map(), ambiguous = new Set();
    for (const person of people) {
      try {
        const recipient = await resolveRecipient(person.id);
        if (!validRecipient(recipient, person)) continue;
        for (const [map, key] of [[seenChats, recipient.conversationId], [seenUsers, recipient.mizitoUserId]]) {
          if (map.has(key)) { ambiguous.add(map.get(key)); ambiguous.add(person.id); }
          map.set(key, person.id);
        }
        recipients.set(person.id, {conversationId: recipient.conversationId, mizitoUserId: recipient.mizitoUserId});
      } catch {
        // An unverified mapping is never eligible for delivery.
      }
    }
    const results = [...calendarResults];
    for (const plan of plans) {
      const counts = {sent: 0, skipped: 0, unavailable: 0, uncertain: 0};
      for (const person of people) {
        const recipient = recipients.get(person.id);
        if (!recipient || ambiguous.has(person.id)) { counts.unavailable++; continue; }
        const job = [plan.key, person.id];
        if (journal.status(...job)) { counts.skipped++; continue; }
        let text, files;
        try {
          if (plan.kind === 'missing-hours') {
            const dates = checkedDates(await dailyStatus(person.id, plan.range), person, plan.range);
            if (!dates.length) { counts.skipped++; continue; }
            text = missingMessage(dates);
            files = [];
          } else {
            files = checkedFiles(await officialAttendance(person.id, plan.range), person, plan.range);
            text = reportMessage(plan);
          }
        } catch {
          counts.unavailable++;
          continue;
        }
        // Claim only after read-side validations. A crash after claim never
        // replays a possibly delivered private message.
        if (!journal.claim(...job)) { counts.skipped++; continue; }
        let verified = false;
        try {
          const receipt = await sendPrivate({...recipient, personId: person.id, text, files});
          verified = receipt?.verified === true && receipt.personId === person.id &&
            receipt.conversationId === recipient.conversationId && receipt.mizitoUserId === recipient.mizitoUserId &&
            id(receipt.messageId);
        } catch {
          // A timed-out send may still have succeeded.
        }
        journal.finish(...job, verified ? 'sent' : 'uncertain');
        counts[verified ? 'sent' : 'uncertain']++;
      }
      results.push({kind: plan.kind, ...counts});
    }
    return results;
  };
}
