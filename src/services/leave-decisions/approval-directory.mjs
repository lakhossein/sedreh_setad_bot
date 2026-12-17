import {stableId} from '../../domain/leave-decisions.mjs';

// Use only the verified organizational title shown on the member record.
// Generic roles are not evidence of a unit. Any direct reporting exception is explicit.
const unitTokens = [
  ['hq', /(?:^| )ستاد(?: |$)/u],
  ['data', /(?:^| )دیتا(?: |$)/u],
  ['geo', /(?:^| )ژئو(?: |$)/u],
  ['edge', /(?:^| )(?:ادج|اج)(?: |$)/u],
];

function verifiedTitle(member) {
  if (member?.verified !== true || typeof member.title !== 'string' ||
      member.title.length > 100 || /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(member.title)) return '';
  return member.title.normalize('NFKC').replace(/ي/gu,'ی').replace(/ك/gu,'ک')
    .replace(/[\u200c\s]+/gu,' ').trim();
}

export function unitIdsFromVerifiedTitle(member) {
  const title = verifiedTitle(member);
  return unitTokens.filter(([, pattern]) => pattern.test(title)).map(([id]) => id);
}

/** Resolves only unique observed IDs and the direct manager in the owner's private policy. */
export function makeApprovalDirectory({readMembership, readPolicy, resolveRecipient}) {
  return {
    async resolve(personId) {
      if (!stableId(personId)) return null;
      const [policy, membership] = await Promise.all([readPolicy(), readMembership(personId)]);
      if (policy?.verified !== true || !stableId(policy.executiveId) ||
          !Array.isArray(policy.units) || !policy.units.length ||
          membership?.verified !== true || membership.personId !== personId ||
          !Array.isArray(membership.unitIds)) return null;
      const byUnit = new Map();
      for (const unit of policy.units) {
        if (!stableId(unit?.id) || !stableId(unit.leadId) || byUnit.has(unit.id)) return null;
        byUnit.set(unit.id, unit.leadId);
      }
      if (personId === policy.executiveId) return null;
      const recognized = [...new Set(membership.unitIds)].filter(id => byUnit.has(id));
      const isLead = [...byUnit.values()].includes(personId);
      const advisorReportsToExecutive = policy.technicalAdvisorToExecutive === true && verifiedTitle(membership) === 'مشاور فنی';
      const managerId = isLead || advisorReportsToExecutive ? policy.executiveId :
        recognized.length === 1 ? byUnit.get(recognized[0]) : null;
      if (!managerId || managerId === personId) return null;

      const [employee, manager] = await Promise.all([
        resolveRecipient(personId), resolveRecipient(managerId),
      ]);
      const proven = (recipient, expected) => recipient?.verified === true &&
        recipient.personId === expected && stableId(recipient.mizitoUserId);
      if (!proven(employee,personId) || !proven(manager,managerId) ||
          employee.mizitoUserId === manager.mizitoUserId) return null;
      return {verified:true,personId,employeeId:employee.mizitoUserId,managerId:manager.mizitoUserId,
        ...(typeof manager.name==='string'?{managerName:manager.name}:{}),
        ...(typeof manager.honorific==='string'?{managerHonorific:manager.honorific}:{}),
        ...(typeof employee.honorific==='string'?{employeeHonorific:employee.honorific}:{})};
    },
  };
}
