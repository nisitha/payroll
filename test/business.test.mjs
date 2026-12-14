import test from 'node:test';
import assert from 'node:assert/strict';
import { initialWorkspace } from '../demo.mjs';
import { HEADER, addManualPunch, addManualPunchTimes, voidManualPunch, approve, calculate, planAttendanceImport, applyAttendanceImport, parseAttendance,
  updateLeave, addAdjustment, voidAdjustment, payrollRegister, makeDraft, groMarketPolicy, DEFAULT_POLICY } from '../payroll.mjs';
import { createBackup, planBackupRestore, readBackup, statementZip } from '../storage.mjs';

const month = '2026-11';
const now = new Date('2026-12-07T00:00:00Z');
const decode = (source, key = 'demo') => readBackup(JSON.stringify(createBackup(source,key,now)),key);
const plain = value => JSON.parse(JSON.stringify(value));

test('GRO Market prorates attendance allowance once per worked date up to 26 dates', () => {
  const workspace = { ...initialWorkspace('live'), policy:groMarketPolicy(DEFAULT_POLICY) };
  for (const [worked,allowance] of [[0,0],[20,769231],[26,1000000],[27,1000000]]) {
    const rows = Array.from({ length:worked + 1 },(_,index) => {
      const date = '2026-10-' + String(index + 1).padStart(2,'0');
      const punches = [`Sample,001,001,${date},08:00:00,IN,1,0,0,0,1`];
      if (index < worked) punches.push(`Sample,001,001,${date},17:00:00,OUT,1,0,0,0,2`);
      return punches;
    });
    const parsed = parseAttendance([HEADER,...rows.flat()].join('\n'));
    const { workspace:imported } = applyAttendanceImport(workspace,planAttendanceImport(parsed,workspace),3000000);
    const draft = imported.months['2026-10'];
    const [{ pay }] = calculate(draft,draft.roster).people;
    assert.equal(pay.workedDates,worked);
    assert.equal(pay.attendanceAllowance,allowance);
    assert.equal(pay.gross,pay.basic + pay.saturdayOvertime + pay.overtime + pay.doubleOvertime + pay.poyaPay + allowance);
    assert.equal(pay.epfBase,pay.basic);
    assert.equal(pay.etfBase,pay.basic);
  }
});

test('GRO Market CSV import fills official Poya dates for each detected month', () => {
  const workspace = { ...initialWorkspace('live'), policy:groMarketPolicy(DEFAULT_POLICY) };
  const dates = ['2026-05-01','2026-05-02','2026-05-30','2027-02-20'];
  const parsed = parseAttendance([HEADER,...dates.flatMap(date => [
    `Sample,001,001,${date},08:00:00,IN,1,0,0,0,1`,
    `Sample,001,001,${date},17:00:00,OUT,1,0,0,0,2`,
  ])].join('\n'));
  const { workspace:imported } = applyAttendanceImport(workspace,planAttendanceImport(parsed,workspace),3000000);
  const may = imported.months['2026-05'];
  const february = imported.months['2027-02'];
  assert.deepEqual(may.policy.holidays,['2026-05-01','2026-05-30']);
  assert.deepEqual(february.policy.holidays,['2027-02-20']);
  assert.equal(calculate(may,may.roster).people[0].pay.poyaPay,200000);
  assert.equal(calculate(february,february.roster).people[0].pay.poyaPay,100000);
  assert.deepEqual(groMarketPolicy(may.policy,'2028-01').holidays,[]);
});

test('GRO Market import applies the Saturday threshold, Poya pay, leave and basic-only contributions', () => {
  const month = '2026-10';
  const shifts = [['03','13:00'],['10','12:59'],['17','20:00'],['25','17:00'],['26','20:30']];
  const csv = [HEADER,...shifts.flatMap(([date,end]) => [
    `Sample,001,001,${month}-${date},08:00:00,IN,1,0,0,0,1`,
    `Sample,001,001,${month}-${date},${end}:00,OUT,1,0,0,0,2`,
  ])].join('\n');
  const batch = parseAttendance(csv).months.get(month);
  const policy = { ...DEFAULT_POLICY, groMarket:true, holidays:['2026-10-03','2026-10-10','2026-10-25'] };
  let draft = makeDraft(batch,policy);
  const roster = { '001':{ basic:3000000, allowance:0, shift:{} } };
  for (const date of ['05','06','07','08','09']) {
    draft = updateLeave(draft,month,'001',`${month}-${date}`,{
      kind:date === '09' ? 'nopay' : 'paid', days:1, amount:0, reason:'Owner approved',
    });
  }
  draft = addAdjustment(draft,'001',{ kind:'salesAllowance', amount:100000, reason:'Owner approved', ot:false, epf:false, etf:false });
  const [person] = calculate(draft,roster).people;
  assert.deepEqual(person.days.filter(day => day.interval).map(day => day.counts),
    [{regular:240,ot:0,double:0},{regular:239,ot:0,double:0},{regular:240,ot:180,double:240},
      {regular:480,ot:0,double:0},{regular:480,ot:180,double:30}]);
  assert.equal(person.pay.saturdayMinutes,360);
  assert.equal(person.pay.saturdayOvertime,112500);
  assert.equal(person.pay.poyaPay,200000);
  assert.equal(person.pay.leaveDeduction,100000);
  assert.equal(person.paidLeave,4);
  assert.equal(person.pay.salesAllowance,100000);
  assert.equal(person.pay.epfBase,3000000);
  assert.equal(person.pay.etfBase,3000000);
});

function readyWorkspace() {
  const demo = initialWorkspace('demo');
  const draft = demo.months[month];
  demo.months[month] = approve({ ...draft, rulesConfirmed: true, exclusions: { 0:'Synthetic', 1:'Synthetic' },
    reviews: { '003': { '2026-11-03': { skip: true, reason:'Synthetic review' } } } }, draft.roster);
  return demo;
}

test('a versioned backup round-trips draft records, settings and approved amounts without using its revision', () => {
  const source = readyWorkspace();
  source.revision = 19;
  source.branding = { name:'Synthetic Company', logo:'', address:'10 Sample Road',
    email:'payroll@example.test', phones:'+94 11 000 0000, +94 77 000 0000', registration:'SAMPLE-123' };
  const backup = decode(source,'live');
  assert.equal(backup.version,1);
  assert.equal(Object.hasOwn(backup.data,'revision'),false);
  const blank = initialWorkspace('live');
  const plan = planBackupRestore(blank,backup);
  assert.deepEqual(plan.entries,[{ month,status:'add',approved:true }]);
  assert.equal(plan.employeesAdded,3);
  assert.equal(plan.restoresSettings,true);
  assert.deepEqual(plan.workspace.branding,source.branding);
  assert.deepEqual(plan.workspace.months,plain(source.months));
  assert.equal(plan.workspace.revision,0);
  assert.deepEqual(calculate(plan.workspace.months[month],{}),plain(source.months[month].snapshot.result));
});

test('restore skips approved and draft conflicts, retains local employee data and reports matching months', () => {
  const source = readyWorkspace(), target = readyWorkspace();
  const locked = target.months[month];
  source.months[month].snapshot.payslipBranding = { name:'Incoming only', logo:'' };
  source.roster['001'].basic = 123400;
  const plan = planBackupRestore(target,decode(source));
  assert.equal(plan.entries[0].status,'locked');
  assert.strictEqual(plan.workspace.months[month],locked);
  assert.equal(plan.employeeConflicts,1);
  assert.strictEqual(plan.workspace.roster['001'],target.roster['001']);
  assert.equal(planBackupRestore(source,decode(source)).entries[0].status,'unchanged');
  const draft = initialWorkspace('demo');
  assert.equal(planBackupRestore(draft,decode(source)).entries[0].status,'conflict');
  assert.strictEqual(planBackupRestore(draft,decode(source)).workspace.months[month],draft.months[month]);
});

test('legacy snapshots and unbranded draft workspaces remain restorable', () => {
  const existing = readyWorkspace();
  delete existing.months[month].snapshot.policy;
  delete existing.policy.repeatStart;
  delete existing.months[month].policy.repeatStart;
  delete existing.roster['001'].epfAllowance;
  assert.deepEqual(decode(existing).data.months,plain(existing.months));
  assert.deepEqual(decode(initialWorkspace('demo')).data.months,initialWorkspace('demo').months);
});

test('invalid versions, scope, dates, policies, incomplete snapshots and spoofed images fail closed', () => {
  const backup = createBackup(readyWorkspace(),'demo',now);
  assert.throws(() => readBackup(JSON.stringify(backup),'live'),/matching workspace/);
  assert.throws(() => readBackup(JSON.stringify({ ...backup,version:2 }),'demo'),/unsupported/);
  assert.throws(() => readBackup('{"__proto__":{}}','demo'),/not valid/);
  for (const corrupt of [
    value => { value.data.months[month].batch.punches[0].date = '2026-11-31'; },
    value => { value.data.policy.divisor = 0; },
    value => { value.data.months[month].snapshot.result.people.pop(); },
    value => { value.data.branding = { name:'Synthetic',logo:'data:image/svg+xml;base64,PHN2Zz4=' }; },
    value => { value.data.roster['001'].epfAllowance = 9999999999; },
  ]) {
    const invalid = structuredClone(backup);
    corrupt(invalid);
    assert.throws(() => readBackup(JSON.stringify(invalid),'demo'),/invalid payroll data/);
  }
});

const manual = (direction,time,overrides = {}) => ({
  id:'0009', name:'Synthetic Manual', date:'2026-11-02', direction,time,reason:'Verified with employee', ...overrides,
});

test('manual entry saves a pair without a reason and rejects a duplicate without a partial update', () => {
  const workspace = initialWorkspace('live');
  const input = { id:'001', name:'Sample', date:'2026-11-02', inTime:'08:30', outTime:'17:30' };
  const updated = addManualPunchTimes(workspace,input);
  const records = updated.months[month].manualPunches['001'].dates[input.date];
  assert.deepEqual(records.map(({ direction,time,reason }) => [direction,time,reason]),
    [['IN','08:30:00',''],['OUT','17:30:00','']]);
  assert.deepEqual(decode(updated,'live').data.months[month].manualPunches,updated.months[month].manualPunches);
  assert.throws(() => addManualPunchTimes(updated,{ ...input, inTime:'08:20' }),/already recorded/);
  assert.throws(() => addManualPunchTimes(workspace,{ ...input, outTime:'08:00' }),/OUT must be after IN/);
  assert.equal(records.length,2);
  assert.deepEqual(workspace.months,{});
});

test('manual entry can open a month, preserves leading zeros and audit evidence, and computes one paired shift', () => {
  const empty = initialWorkspace('live');
  const first = addManualPunch(empty,manual('IN','08:30'),now.toISOString());
  assert.equal(calculate(first.months[month],{}).people[0].days[0].exception,'Missing OUT punch');
  assert.throws(() => addManualPunch(first,manual('IN','08:30:00')),/already recorded/);
  const second = addManualPunch(first,manual('OUT','19:00'),now.toISOString());
  const draft = second.months[month];
  const person = calculate(draft,{}).people[0];
  assert.equal(person.id,'0009');
  assert.deepEqual(person.counts,{ regular:480,ot:90,double:0 });
  assert.ok(person.days[0].punches.every(punch => punch.source === 'Manual entry' && punch.recordedAt === now.toISOString()));
  const voided = voidManualPunch(draft,'0009','2026-11-02',1,'Wrong hour',now.toISOString());
  assert.equal(calculate(voided,{}).people[0].days[0].exception,'Missing OUT punch');
  assert.equal(voided.manualPunches['0009'].dates['2026-11-02'][1].voidReason,'Wrong hour');
  assert.deepEqual(decode(second,'live').data.months[month].manualPunches,draft.manualPunches);
});

test('manual confirmation of a device timestamp keeps source evidence without paying twice, and re-import preserves overrides', () => {
  const source = initialWorkspace('demo');
  const withManual = addManualPunch(source,manual('OUT','19:00', {id:'001',name:'Sample, A'}),now.toISOString());
  const draft = withManual.months[month];
  const day = calculate(draft,draft.roster).people[0].days[0];
  assert.deepEqual(day.counts,{ regular:480,ot:90,double:0 });
  assert.equal(day.punches.find(p => p.source === 'Manual entry').direction,'OUT');
  assert.equal(day.punches.find(p => p.time === '19:00:00' && !p.source).exactRepeats,1);
  draft.reviews = { '001': { '2026-11-02': { skip:true, reason:'Prior owner review' } } };
  const change = parseAttendance([HEADER,
    '"Sample, A",001,C,2026-11-02,08:30:00,IN,1,0,0,0,1',
    '"Sample, A",001,C,2026-11-02,18:55:00,OUT,1,0,0,0,2',
  ].join('\n'));
  const plan = planAttendanceImport(change,withManual,month);
  assert.equal(plan.entries[0].status,'conflict');
  const refreshed = applyAttendanceImport(withManual,plan,null,true).workspace.months[month];
  assert.strictEqual(refreshed.reviews,draft.reviews);
  assert.strictEqual(refreshed.manualPunches,draft.manualPunches);
  const updated = calculate(refreshed,refreshed.roster);
  assert.match(updated.people[0].days[0].exception,/evidence changed/);
  assert.equal(updated.people[0].counts.ot,0);
  assert.equal(updated.ready,false);
});

test('opposite explicit directions require review and approved manual attendance cannot change', () => {
  const live = initialWorkspace('live');
  const a = addManualPunch(live,manual('IN','08:30'));
  const two = addManualPunch(a,manual('OUT','19:00'));
  const conflict = addManualPunch(two,manual('OUT','08:30'));
  assert.match(calculate(conflict.months[month],{}).people[0].days[0].exception,/Multiple/);
  const paid = { '0009': { basic:3500000, allowance:0, shift:{} } };
  two.months[month] = approve({ ...two.months[month], roster:paid, rulesConfirmed:true }, paid);
  assert.throws(() => addManualPunch(two,manual('IN','09:00')),/locked/);
  assert.throws(() => voidManualPunch(two.months[month],'0009','2026-11-02',0,'Correction'),/locked/);
  assert.equal(decode(two,'live').data.months[month].snapshot.result.people[0].counts.ot,90);
});

test('leave uses explicit deductions, leaves earning bases intact and holds conflicting punch dates', () => {
  const source = initialWorkspace('demo').months[month];
  const base = calculate(source,source.roster).people[0].pay;
  const paid = updateLeave(source,month,'001','2026-11-04',{ kind:'paid',amount:0,reason:'Paid day' });
  const unpaid = updateLeave(paid,month,'001','2026-11-05',{ kind:'unpaid',amount:50000,reason:'Fixed amount approved' });
  const noPay = updateLeave(unpaid,month,'001','2026-11-06',{ kind:'nopay',amount:12500,reason:'Explicit no-pay amount' });
  const row = calculate(noPay,noPay.roster).people[0];
  assert.equal(row.pay.leaveDeduction,62500);
  assert.equal(row.pay.net,base.net - 62500);
  assert.equal(row.pay.epfBase,base.epfBase);
  assert.equal(row.pay.etfBase,base.etfBase);
  assert.equal(row.days.filter(day => day.leave).length,3);
  const conflicting = updateLeave(source,month,'001','2026-11-02',{ kind:'unpaid',amount:50000,reason:'Needs review' });
  const held = calculate(conflicting,conflicting.roster).people[0];
  assert.match(held.days[0].exception,/conflicts with attendance/);
  assert.equal(held.pay.leaveDeduction,0);
  assert.equal(held.counts.ot,0);
  assert.throws(() => updateLeave(source,month,'001','2026-11-02',{ kind:'paid',amount:50000,reason:'Invalid' }),/valid date/);
});

test('adjustment categories honor explicit bases, void history and approval limits', () => {
  const source = initialWorkspace('demo').months[month];
  const original = calculate(source,source.roster).people[0].pay;
  const input = (kind,amount,flags = {}) => ({ kind, amount, reason:'Synthetic owner decision', ot:false, epf:false, etf:false, ...flags });
  const allowance = addAdjustment(source,'001',input('allowance',500000,{ reason:undefined,ot:true,epf:true }),now.toISOString());
  assert.equal(allowance.adjustments['001'][0].reason,'');
  const bonus = addAdjustment(allowance,'001',input('bonus',100000,{ etf:true }),now.toISOString());
  const recovery = addAdjustment(bonus,'001',input('advance',100000),now.toISOString());
  const withAdjustments = calculate(recovery,recovery.roster).people[0].pay;
  assert.equal(withAdjustments.additionalEarnings,600000);
  assert.equal(withAdjustments.advances,100000);
  assert.equal(withAdjustments.overtime,60938);
  assert.equal(withAdjustments.epfBase,original.epfBase + 500000);
  assert.equal(withAdjustments.etfBase,original.etfBase + 100000 + 4688);
  assert.equal(withAdjustments.net,withAdjustments.gross - withAdjustments.employeeEPF - 100000);
  assert.throws(() => addAdjustment(source,'001',input('advance',100000,{ ot:true })),/permitted/);
  assert.throws(() => addAdjustment(source,'001',input('bonus',100000,{ epf:true })),/permitted/);
  const excessive = addAdjustment(recovery,'001',input('deduction',1e9));
  assert.match(calculate(excessive,excessive.roster).people[0].paymentException,/exceed/);
  const voided = voidAdjustment(excessive,'001',3,'Synthetic correction');
  assert.equal(calculate(voided,voided.roster).people[0].pay.net,withAdjustments.net);
  assert.equal(voided.adjustments['001'][3].voidReason,'Synthetic correction');
  const locked = readyWorkspace().months[month];
  assert.throws(() => addAdjustment(locked,'001',input('bonus',100000)),/locked/);
  const backup = decode({ ...initialWorkspace('demo'),months:{ [month]:voided } });
  assert.deepEqual(backup.data.months[month].adjustments,voided.adjustments);
});

test('monthly register keeps draft and approved totals separate and honors period bounds', () => {
  const source = readyWorkspace();
  const frozen = source.months[month].snapshot.result.people[0].pay.net;
  source.months[month].roster['001'] = { ...source.roster['001'], basic:1234 };
  const december = addManualPunch(source,manual('IN','08:30',{ date:'2026-12-01' }));
  const values = payrollRegister(december);
  assert.deepEqual(values.map(item => [item.month,item.approved]),[[month,true],['2026-12',false]]);
  assert.equal(values[0].people[0].net,frozen);
  assert.equal(values[1].totals.net,null);
  assert.equal(values[1].calculated,0);
  assert.deepEqual(payrollRegister(december,'2026-12','2026-12'),[values[1]]);
  assert.throws(() => payrollRegister(december,'2027-01','2026-12'),/valid date range/);
});

test('statement archives use separate stored ZIP entries and reject unsafe file paths', async () => {
  const archive = statementZip([{ name:'payslip-one.html',text:'One' },{ name:'payslip-two.html',text:'Two' }]);
  const bytes = new DataView(await archive.arrayBuffer());
  assert.equal(bytes.getUint32(0,true),0x04034b50);
  assert.equal(bytes.getUint32(bytes.byteLength - 22,true),0x06054b50);
  assert.equal(bytes.getUint16(bytes.byteLength - 12,true),2);
  assert.throws(() => statementZip([{ name:'../unsafe.html',text:'x' }]),/invalid/);
});
