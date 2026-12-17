import test from 'node:test';
import assert from 'node:assert/strict';
import {makeApprovalDirectory,unitIdsFromVerifiedTitle} from '../src/services/leave-decisions/approval-directory.mjs';

const policy = {verified:true,executiveId:'exec',units:[{id:'one',leadId:'lead-1'},{id:'two',leadId:'lead-2'}]};
const contact = async personId => ({verified:true,personId,mizitoUserId:'m-'+personId});
const directory = (unitIds, resolveRecipient=contact, readPolicy=async()=>policy) =>
  makeApprovalDirectory({readPolicy,resolveRecipient,readMembership:async personId=>({verified:true,personId,unitIds})});

test('direct lead for a member and CEO for a unit lead, with stable private identities',async()=>{
  assert.deepEqual(await directory(['other','one']).resolve('employee'),
    {verified:true,personId:'employee',employeeId:'m-employee',managerId:'m-lead-1'});
  assert.equal((await directory(['one']).resolve('lead-1')).managerId,'m-exec');
  assert.equal(await directory(['one']).resolve('exec'),null);
});

test('does not guess when unit or directory binding is ambiguous, or configuration is unapproved',async()=>{
  assert.equal(await directory(['one','two']).resolve('employee'),null);
  assert.equal(await directory(['other']).resolve('employee'),null);
  assert.equal(await directory(['one'],async personId=>({verified:true,personId,mizitoUserId:'duplicate'})).resolve('employee'),null);
  assert.equal(await directory(['one'],contact,async()=>({...policy,verified:false})).resolve('employee'),null);
});

test('organizational titles route only when an explicit unit is present',()=>{
 const units = title => unitIdsFromVerifiedTitle({title,verified:true});
 assert.deepEqual(units('مدیر ستاد'),['hq']);
 assert.deepEqual(units('توسعه‌دهنده سدره دیتا'),['data']);
 assert.deepEqual(units('کارشناس سدره ژئو'),['geo']);
 assert.deepEqual(units('مسئول فنی سدره اج'),['edge']);
 assert.deepEqual(units('مسئول فنی سدره ادج'),['edge']);
 assert.deepEqual(units('مشاور فنی'),[]);
 assert.deepEqual(units('مدیرعامل'),[]);
 assert.deepEqual(units('مشاور دیتا و ژئو'),['data','geo']);
 assert.deepEqual(unitIdsFromVerifiedTitle({title:'مدیر ستاد',verified:false}),[]);
});

test('technical-advisor exception is opt-in and exact; other advisers are not routed',async()=>{
 const make=(title, technicalAdvisorToExecutive)=>makeApprovalDirectory({
   readPolicy:async()=>({...policy,technicalAdvisorToExecutive}), resolveRecipient:contact,
   readMembership:async personId=>({verified:true,personId,title,unitIds:[]}),
 });
 assert.equal((await make('مشاور فنی',true).resolve('person')).managerId,'m-exec');
 assert.equal(await make('مشاور فنی',false).resolve('person'),null);
 assert.equal(await make('مشاور مالی',true).resolve('person'),null);
});
