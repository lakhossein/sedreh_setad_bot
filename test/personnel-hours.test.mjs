import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {planPersonnelHours, makePersonnelHours} from '../src/services/personnel-hours/main.mjs';
import {PersonnelHoursJournal} from '../src/services/personnel-hours/journal.mjs';

const mid = '2026-12-07T04:30:00Z';
const first = '2026-12-22T04:30:00Z';
const reminder = '2026-12-17T05:30:00Z';
const options = {reminderAt:'09:00', reminderLookback: 3};
const mockPeople = [
  {id: 'fixture-a', active: true},
  {id: 'fixture-b', active: true},
  {id: 'fixture-inactive', active: false},
];

function setup(t, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'personnel-hours-'));
  let journal = new PersonnelHoursJournal(dir);
  t.after(() => {journal.close(); rmSync(dir, {recursive:true,force:true});});
  const messages = [];
  const officialAttendance = async (personId, range) => ({
    source: 'finto-official', verified: true, personId, range,
    files: [{format:'pdf',artifactId:personId+'-pdf'},{format:'xlsx',artifactId:personId+'-xlsx'}],
  });
  const resolveRecipient = async personId => ({
    verified:true,type:'private',personId,conversationId:'dm-'+personId,mizitoUserId:'user-'+personId,
  });
  const build = () => makePersonnelHours({
    journal,roster:async()=>mockPeople,officialAttendance,resolveRecipient,
    companyCalendar:async date=>({verified:true,date,workday:true}),
    sendPrivate: async message=>{
      messages.push(message);
      return {...message,verified:true,messageId:'fixture-receipt'};
    },...extra,
  });
  return {messages,build,dir, reopen(){journal.close();journal = new PersonnelHoursJournal(dir);}};
}

test('Jalali calendar triggers at 08:00 Tehran and honors month lengths and year rollover', ()=>{
  assert.deepEqual(planPersonnelHours(mid)[0].range,{from:'1405/09/01',to:'1405/09/15'});
  assert.deepEqual(planPersonnelHours(first)[0].range,{from:'1405/09/01',to:'1405/09/30'});
  assert.equal(planPersonnelHours('2026-09-23T04:30:00Z')[0].range.to,'1405/06/31');
  assert.deepEqual(planPersonnelHours('2027-03-21T04:30:00Z')[0].range,
    {from:'1405/12/01',to:'1405/12/29'});
  assert.deepEqual(planPersonnelHours('2026-12-07T04:29:59Z'),[]);
  assert.deepEqual(planPersonnelHours('2026-12-07T04:31:00Z'),[]);
  assert.deepEqual(planPersonnelHours(reminder),[]);
  assert.deepEqual(planPersonnelHours(reminder,options)[0].range,{from:'1405/09/23',to:'1405/09/25'});
});

test('delivery is per person, official original only, correct hashtags and deduplicated durably', async t=>{
  const f = setup(t);
  const result = await f.build()(mid);
  assert.deepEqual(result,[{kind:'mid-month',sent:2,skipped:0,unavailable:0,uncertain:0}]);
  assert.equal(f.messages.length,2);
  for(const m of f.messages) {
    assert.equal(m.conversationId,'dm-'+m.personId);
    assert.deepEqual(m.files.map(f=>f.artifactId),[m.personId+'-pdf']);
    assert.match(m.text,/سلام روز بخیر\nساعات کاری #بازبینی_میانه_ماه/);assert.ok(m.text.endsWith('\n#بات_ستاد_سدره'));
  }
  assert.equal(statSync(join(f.dir,'personnel-hours.sqlite')).mode & 0o777,0o600);
  f.reopen();
  let [r]=await f.build()(mid);
  assert.equal(r.skipped,2);
  assert.equal(f.messages.length,2);
  [r]=await f.build()(first);
  assert.equal(r.sent,2);
  assert.doesNotMatch(f.messages.at(-1).text,/#بازبینی_میانه_ماه/);
  assert.match(f.messages.at(-1).text,/۱۴۰۵\/۰۹\/۳۰/);
});

test('rejects group, duplicate, unverified and wrong-person destinations without sending', async t=>{
  for(const type of ['group','duplicate','unverified','wrong-person']){
    const f=setup(t,{resolveRecipient:async personId=>({
      verified:type!=='unverified',type:type==='group'?'group':'private',
      personId:type==='wrong-person'?'wrong':personId,
      conversationId:type==='duplicate'?'dm-shared':'dm-'+personId,mizitoUserId:'user-'+personId,
    })});
    assert.equal((await f.build()(mid))[0].unavailable,2);
    assert.equal(f.messages.length,0);
  }
});

test('rejects partial, non-official or wrong-person artifacts', async t=>{
  for(const bad of ['range','source','personId','files','verified']){
    const f=setup(t,{officialAttendance:async(personId,range)=>({
      source:'finto-official',verified:true,personId,range,files:[
        {artifactId:'one', format:'pdf'},{artifactId:'two',format:'xlsx'},
      ],[bad]:undefined,
    })});
    assert.equal((await f.build()(mid))[0].unavailable,2);
    assert.equal(f.messages.length,0);
  }
});

test('missing-hours message excludes incomplete punches, excused and nonworking days', async t=>{
  const f=setup(t,{dailyStatus:async(personId,range)=>{
    const base = {requiredWorkday:true,excused:false,entryRecorded:false,exitRecorded:false,hoursSubmitted:false};
    return {source:'finto',complete:true,personId,range,rows:[
      {...base,date:'1405/09/23',requiredWorkday:personId==='fixture-a',excused:personId==='fixture-b'},
      {...base,date:'1405/09/24',entryRecorded:true},
      {...base,date:'1405/09/25',hoursSubmitted:true},
    ]};
  }});
  assert.deepEqual(await f.build()(reminder,options),[{kind:'missing-hours',sent:1,skipped:1,unavailable:0,uncertain:0}]);
  assert.deepEqual(f.messages[0].files,[]);
  assert.equal(f.messages[0].text,'سلام وقت بخیر ساعات کاری مربوط به روزهای ۱۴۰۵/۰۹/۲۳ ثبت نشده است.\n#بات_ستاد_سدره');
});

test('an incomplete snapshot, concurrent worker or uncertain delivery never triggers a replay',async t=>{
  const f=setup(t,{dailyStatus:async(personId,range)=>({source:'finto',complete:true,personId,range,rows:[]})});
  assert.equal((await f.build()(reminder,options))[0].unavailable,2);
  assert.equal(f.messages.length,0);
  let sends=0;
  const g=setup(t,{sendPrivate:async()=>{sends++; throw new Error('timeout');}});
  const results=await Promise.all([g.build()(mid),g.build()(mid)]);
  assert.equal(results.flat().reduce((n,r)=>n+r.uncertain,0),2);
  assert.equal(sends,2);
  g.reopen();
  assert.equal((await g.build()(mid))[0].skipped,2);
  assert.equal(sends,2);
});

test('09:00 reminders require a verified company workday for the scheduled date', async t=>{
  for(const [adapter, expected] of [
    [undefined, 'unverified'],
    [async date=>({date,verified:false,workday:true}), 'unverified'],
    [async ()=>({date:'1405/09/25',verified:true,workday:true}), 'unverified'],
    [async date=>({date,verified:true,workday:false}), 'closed'],
  ]){
    const f=setup(t,{companyCalendar:adapter,roster:async()=>{throw Error('must not load roster');}});
    const [result]=await f.build()(reminder,options);
    assert.equal(result.calendar,expected);
    assert.equal(f.messages.length,0);
  }
});
