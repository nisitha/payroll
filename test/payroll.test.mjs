import test from 'node:test';
import assert from 'node:assert/strict';
import { HEADER, DEFAULT_POLICY, parseAttendance, coverage, makeDraft, calculate, approve, manualInterval, legacyApprovedEPF,
  planAttendanceImport, applyAttendanceImport } from '../payroll.mjs';
import { SYNTHETIC_CSV, initialWorkspace } from '../demo.mjs';

const demo = () => initialWorkspace('demo');
const november = '2026-11';

test('BOM, CRLF, quoting, canonical text IDs, month scope, exclusions and duplicate punches', () => {
  const { total, months, unassigned } = parseAttendance(SYNTHETIC_CSV);
  assert.equal(total, 14);
  assert.deepEqual(coverage(months.get(november)), { employees: 3, days: 2, punches: 7, excluded: 2, duplicates: 1, flagged: 1 });
  assert.deepEqual(coverage(months.get('2026-12')), { employees: 1, days: 1, punches: 2, excluded: 0, duplicates: 0, flagged: 0 });
  assert.equal(months.get(november).punches[0].name, 'Sample, A');
  assert.deepEqual([...new Set(months.get(november).punches.map(p => p.id))], ['001','002','003']);
  assert.equal(unassigned.issues[0].reason, 'Invalid calendar date');
  assert.throws(() => parseAttendance(HEADER + '\r\n"unfinished'), /unfinished/);
  assert.throws(() => parseAttendance('wrong,header\r\na,b'), /header/);
});

test('480 regular and 90 OT with bounded inference, explicit second employee, no blank-name pay', () => {
  const { months, roster } = demo();
  const draft = months[november];
  const result = calculate(draft, roster);
  const [one,two,three] = result.people;
  assert.deepEqual(one.counts, { regular: 480, ot: 90, double: 0 });
  assert.equal(one.days[0].interval.source, 'Two-punch inference');
  assert.equal(one.pay.overtime, 56250);
  assert.equal(one.pay.net, one.pay.gross - one.pay.employeeEPF);
  assert.equal(one.pay.cost, one.pay.gross + one.pay.employerEPF + one.pay.employerETF);
  assert.deepEqual(two.counts, { regular: 480, ot: 0, double: 0 });
  assert.equal(two.days[0].interval.source, 'Explicit IN/OUT');
  assert.deepEqual(three.counts, { regular: 0, ot: 0, double: 0 });
  assert.equal(three.days[0].exception, 'Multiple punches');
  assert.equal(result.unresolved, 3);
  assert.equal(result.ready, false);
  assert.equal(calculate({ ...draft, policy: { ...draft.policy, infer: false } }, roster).people[0].days[0].exception, 'Direction is unknown');
});

test('a cross-month name conflict is kept separate from same-name employees and invalid directions are flagged', () => {
  const lines = [
    'Sample A,001,C,2026-11-02,08:30:00,IN,1,0,0,0,1',
    'Sample X,001,C,2026-12-02,08:30:00,IN,1,0,0,0,2',
    'Sample A,002,C,2026-11-02,08:30:00,MAYBE,1,0,0,0,3',
    'NULL,002,C,2026-11-02,bad,MAYBE,1,0,0,0,4',
  ];
  const { months } = parseAttendance([HEADER, ...lines].join('\n'));
  const value = makeDraft(months.get(november), DEFAULT_POLICY);
  const result = calculate(value, { '001': { basic: 6000000, allowance: 0, shift: {} } });
  assert.equal(result.people.length, 1);
  assert.deepEqual(result.people[0].names, ['Sample A','Sample X']);
  assert.equal(result.people[0].identityPending, true);
  assert.equal(result.people[0].name, 'Identity needs review');
  assert.equal(result.people[0].pay, null);
  assert.equal(result.issues[0].reason, 'Unrecognized IN/OUT value');
  assert.equal(value.batch.excluded, 1);
});

test('2,328 synthetic rows preserve the six named groups and separately count 342 excluded rows', () => {
  const named = Array.from({ length: 1986 }, (_,i) =>
    ['Synthetic ' + i % 6, '00' + i % 6, 'shared', '2026-11-02',
      '08:' + String(Math.floor(i / 60)).padStart(2,'0') + ':' + String(i % 60).padStart(2,'0'),
      'NULL',1,0,0,0,i].join(','));
  const excluded = Array.from({ length: 342 }, (_,i) => 'NULL,,shared,2026-11-02,08:30:00,NULL,1,0,0,0,' + i);
  const { months, total } = parseAttendance([HEADER, ...named, ...excluded].join('\r\n'));
  const batch = months.get(november);
  assert.equal(total, 2328);
  assert.deepEqual(coverage(batch), { employees: 6, days: 1, punches: 1986, excluded: 342, duplicates: 0, flagged: 0 });
  assert.equal(calculate(makeDraft(batch, DEFAULT_POLICY), {}).unresolved, 6);
});

test('approval requires policy and resolved exceptions, freezes payroll, and repeated import is idempotent', () => {
  const { months, roster } = demo();
  const value = months[november];
  assert.throws(() => approve(value, roster), /Resolve all/);
  const reviewed = { ...value, rulesConfirmed: true, exclusions: { 0:'Test exclusion', 1:'Test exclusion' },
    reviews: { '003': { '2026-11-03': { skip: true, reason: 'Synthetic review' } } } };
  assert.strictEqual(makeDraft(structuredClone(value.batch), value.policy, reviewed), reviewed);
  const locked = approve(reviewed, roster);
  assert.equal(calculate(locked, {}).people[0].pay.basic, 6000000);
  assert.throws(() => makeDraft(value.batch, value.policy, locked), /locked/);
});

test('overnight and overlapping intervals require review; cross-month spans must be split', () => {
  const { months, roster } = demo();
  const draft = months[november];
  const edit = (date,start,end,next) => manualInterval({ start,end,next,pause:0,reason:'Verified' },november,date);
  const changed = { ...draft, reviews: { '001': {
    '2026-11-02': edit('2026-11-02','22:00','07:00',true),
    '2026-11-03': edit('2026-11-03','06:30','09:00',false),
  } } };
  const one = calculate(changed, roster).people[0];
  assert.equal(one.days.filter(d => /overlap/.test(d.exception)).length, 2);
  assert.equal(one.counts.regular + one.counts.ot + one.counts.double, 0);
  assert.throws(() => edit('2026-11-30','22:00','01:00',true), /Split this shift/);
  assert.equal(edit('2026-11-30','22:00','00:00',true).end, 86400);
  const overnight = { ...roster, '001': { ...roster['001'], shift: { start: '20:00', end: '05:00' } } };
  assert.match(calculate(draft, overnight).people[0].days[0].exception, /Overnight/);
});

test('holiday double OT has its own minutes and EPF, ETF and OT bases stay independent', () => {
  const { months, roster } = demo();
  const draft = months[november];
  const changed = { ...draft, policy: { ...draft.policy, holidays: ['2026-11-02'], otBasis: 'fixed', epfBasis: 'basic', etfBasis: 'fixed' } };
  const [one,two] = calculate(changed, roster).people;
  assert.equal(one.days[0].exception, '');
  assert.deepEqual(one.counts, { regular: 0, ot: 0, double: 570 });
  assert.deepEqual(two.counts, { regular: 0, ot: 0, double: 480 });
  assert.equal(one.pay.epfBase, 6000000);
  assert.equal(one.pay.etfBase, 6250000);
  assert.equal(one.pay.otBasis, 6250000);
});

function epfExample() {
  const csv = [HEADER,
    'Sample,001,C,2026-11-02,08:30:00,IN,1,0,0,0,1',
    'Sample,001,C,2026-11-02,19:38:00,OUT,1,0,0,0,2',
  ].join('\n');
  const value = makeDraft(parseAttendance(csv).months.get(november), { ...DEFAULT_POLICY, divisor: 5 });
  const roster = { '001': { basic: 5000000, allowance: 500000, epfAllowance: 500000, shift: {} } };
  return { draft: { ...value, rulesConfirmed: true }, roster };
}

test('EPF excludes overtime and ETF retains its own gross earnings basis', () => {
  const { draft, roster } = epfExample();
  const { pay } = calculate(draft, roster).people[0];
  assert.equal(pay.overtime, 400000);
  assert.equal(pay.epfBase, 5500000);
  assert.equal(pay.employeeEPF, 440000);
  assert.equal(pay.employerEPF, 660000);
  assert.equal(pay.net, 5460000);
  assert.equal(pay.etfBase, 5900000);
  assert.equal(pay.employerETF, 177000);
  const basicOnly = { ...draft, policy: { ...draft.policy, epfBasis: 'basic' } };
  assert.equal(calculate(basicOnly, roster).people[0].pay.epfBase, 5000000);
  const partial = { '001': { ...roster['001'], epfAllowance: 250000 } };
  assert.equal(calculate(draft, partial).people[0].pay.epfBase, 5250000);
});

test('legacy gross drafts need new confirmation and approved legacy results stay frozen', () => {
  const { draft, roster } = epfExample();
  const legacy = { ...draft, policy: { ...draft.policy, epfBasis: 'gross' } };
  const corrected = calculate(legacy, roster);
  assert.equal(corrected.people[0].pay.epfBase, 5500000);
  assert.equal(corrected.rulesConfirmed, false);
  assert.equal(corrected.ready, false);
  assert.throws(() => approve(legacy, roster), /confirm policy/);
  const priorResult = structuredClone(corrected);
  Object.assign(priorResult.people[0].pay, { epfBase: 5900000, employeeEPF: 472000, net: 5428000 });
  const locked = { ...legacy, snapshot: { approvedAt: '2026-12-01', result: priorResult } };
  assert.equal(legacyApprovedEPF(locked), true);
  assert.equal(legacyApprovedEPF(approve(draft, roster)), false);
  assert.deepEqual(calculate(locked, roster), priorResult);
  const unspecified = { '001': { ...roster['001'], epfAllowance: undefined } };
  assert.equal(calculate(draft, unspecified).people[0].pay.epfBase, 5000000);
  assert.equal(calculate(draft, unspecified).pendingEPFAllowances, 1);
  assert.equal(calculate(draft, unspecified).ready, false);
});

function attendanceExample(punches, policy = DEFAULT_POLICY) {
  const rows = punches.map(([time,direction = 'NULL'],i) =>
    ['Sample','001','C','2026-11-02',time,direction,1,5,0,0,i].join(','));
  const csv = [HEADER,...rows].join('\n');
  const batch = parseAttendance(csv).months.get(november);
  const draft = makeDraft(batch, policy);
  const roster = { '001': { basic: 6000000, allowance: 0, shift: {} } };
  return { draft, roster, day: calculate(draft, roster).people[0].days[0] };
}

test('default detection uses real shift overlap and keeps late-arrival post-shift OT', () => {
  const { draft, roster, day } = attendanceExample([['10:00:00'],['19:00:00']]);
  assert.equal(day.interval.source, 'Two-punch inference');
  assert.equal(day.worked, 480);
  assert.deepEqual(day.counts, { regular: 390, ot: 90, double: 0 });
  assert.equal(calculate(draft, roster).people[0].pay.overtime, 56250);
  assert.equal(calculate(draft, roster).ready, false);
  const early = attendanceExample([['08:00:00'],['17:30:00']]).day;
  assert.equal(early.worked, 510);
  assert.deepEqual(early.counts, { regular: 480, ot: 0, double: 0 });
});

test('only compatible leading punches inside the anchored repeat window are ignored', () => {
  const { day } = attendanceExample([['08:30:00'],['08:31:00'],['08:32:00','IN'],['19:00:00']]);
  assert.deepEqual(day.punches.map(p => p.time), ['08:30:00','08:31:00','08:32:00','19:00:00']);
  assert.deepEqual(day.ignoredRepeats.map(p => p.time), ['08:31:00','08:32:00']);
  assert.equal(day.interval.start, 30600);
  assert.equal(day.interval.end, 68400);
  assert.deepEqual(day.counts, { regular: 480, ot: 90, double: 0 });
  const missing = attendanceExample([['08:30:00'],['08:31:00']]).day;
  assert.equal(missing.exception, 'Missing OUT punch');
  assert.equal(missing.worked, null);
  assert.equal(missing.ignoredRepeats.length, 1);
  assert.equal(missing.counts.ot, 0);
  const single = attendanceExample([['17:30:00','OUT']]).day;
  assert.equal(single.exception, 'Missing IN punch');
  assert.equal(single.counts.ot, 0);
  const conflict = attendanceExample([['08:30:00','IN'],['08:31:00','OUT'],['19:00:00']]).day;
  assert.equal(conflict.exception, 'Multiple punches');
  assert.equal(conflict.ignoredRepeats.length, 0);
  assert.equal(conflict.counts.ot, 0);
  const chained = attendanceExample([['08:30:00'],['08:32:00'],['08:34:00'],['19:00:00']]).day;
  assert.equal(chained.exception, 'Multiple punches');
  assert.deepEqual(chained.ignoredRepeats.map(p => p.time), ['08:32:00']);
  const disabled = attendanceExample([['08:30:00'],['08:31:00'],['19:00:00']], { ...DEFAULT_POLICY, repeatStart: 0 }).day;
  assert.equal(disabled.exception, 'Multiple punches');
});

test('untouched old drafts gain automatic detection while explicit settings and approvals are preserved', () => {
  const { draft, roster } = attendanceExample([['10:00:00'],['19:00:00']]);
  const { repeatStart: unused, ...old } = DEFAULT_POLICY;
  const legacy = { ...draft, policy: { ...old, infer: false, arrival: 60, epfBasis: 'gross' } };
  assert.deepEqual(calculate(legacy, roster).people[0].counts, { regular: 390, ot: 90, double: 0 });
  assert.equal(calculate(legacy, roster).ready, false);
  const optOut = { ...draft, policy: { ...draft.policy, infer: false } };
  assert.match(calculate(optOut, roster).people[0].days[0].exception, /Direction/);
  const configuredLegacy = { ...legacy, policy: { ...legacy.policy, arrival: 90, divisor: 29 } };
  assert.match(calculate(configuredLegacy, roster).people[0].days[0].exception, /Direction/);
  const confirmedLegacy = { ...legacy, rulesConfirmed: true };
  assert.equal(calculate(confirmedLegacy, roster).people[0].counts.ot, 0);
  const locked = approve({ ...draft, rulesConfirmed: true }, roster);
  assert.equal(calculate({ ...locked, policy: optOut.policy }, {}).people[0].counts.ot, 90);
  assert.equal(locked.snapshot.policy.infer, true);
  assert.throws(() => approve({ ...optOut, rulesConfirmed: true }, roster), /Resolve all exceptions/);
});

const importPunch = (id, month, time) => [
  id ? 'Synthetic ' + id : 'NULL', id, 'shared', month + '-02', time, 'NULL', 1, 5, 0, 0, 1,
].join(',');
const importRows = rows => parseAttendance([HEADER,...rows].join('\r\n'));
const rowPair = (id, month) => [importPunch(id, month, '08:30:00'), importPunch(id, month, '17:30:00')];

test('one all-month import seeds six IDs across eleven isolated months in calendar order', () => {
  const labels = ['2025-12', ...Array.from({ length: 10 }, (_, i) => '2026-' + String(i + 1).padStart(2, '0'))];
  const groups = [['001','002'], ...labels.slice(1).map((_,i) => ['00' + (i % 6 + 1)])];
  const rows = labels.flatMap((month, i) => [
    ...groups[i].flatMap(id => rowPair(id, month)), importPunch('', month, '09:00:00'),
  ]);
  const plan = planAttendanceImport(importRows(rows.reverse()), initialWorkspace('live'));
  assert.deepEqual(plan.entries.map(e => e.month), labels);
  assert.equal(plan.ids.size, 6);
  const { workspace, counts } = applyAttendanceImport(initialWorkspace('live'), plan, 3500000);
  assert.deepEqual(Object.keys(workspace.months), labels);
  assert.deepEqual(counts, { imported: 11, unchanged: 0, locked: 0, conflict: 0, salaryDrafts: 11 });
  assert.equal(workspace.selected, labels[0]);
  for (const [index, month] of labels.entries()) {
    const draft = workspace.months[month];
    assert.deepEqual(Object.keys(draft.roster), groups[index]);
    assert.equal(draft.batch.excluded, 1);
    const result = calculate(draft, draft.roster);
    assert.deepEqual(result.people.map(person => person.id), groups[index]);
    assert.ok(result.people.every(person => person.pay.basic === 3500000 &&
      person.days.every(day => day.date.startsWith(month))));
  }
});

test('re-import keeps approvals and annotations while bulk salary touches only matched draft employees', () => {
  const live = initialWorkspace('live');
  const january = '2026-01', february = '2026-02', march = '2026-03', april = '2026-04';
  const source = importRows([...rowPair('001',january), ...rowPair('001',february),
    ...rowPair('002',february), ...rowPair('001',march)]);
  const first = applyAttendanceImport(live, planAttendanceImport(source,live), 4900000).workspace;
  const originalJanuary = first.months[january];
  first.months[january] = approve({ ...originalJanuary, rulesConfirmed: true }, originalJanuary.roster);
  const locked = first.months[january];
  const feb = first.months[february];
  feb.roster['001'] = { ...feb.roster['001'], allowance: 150000, epfAllowance: 100000, shift: { break: 45 } };
  first.roster['001'] = { ...first.roster['001'], allowance: 300000, epfAllowance: 200000, shift: { break: 30 } };
  feb.reviews = { '001': { [february + '-02']: { skip: true, reason: 'Saved review' } } };
  feb.exclusions = { 0: 'Saved explanation' };
  feb.rulesConfirmed = true;
  const replacement = importRows([
    ...rowPair('001',april), ...rowPair('001',february), ...rowPair('002',february),
    ...rowPair('001',january), importPunch('001',january,'18:00:00'),
    ...rowPair('001',march), importPunch('001',march,'18:00:00'),
  ]);
  const plan = planAttendanceImport(replacement,first);
  assert.deepEqual(plan.entries.map(entry => [entry.month, entry.status]), [
    [january,'locked'], [february,'unchanged'], [march,'conflict'], [april,'new'],
  ]);
  const updated = applyAttendanceImport(first,plan,3500000);
  assert.deepEqual(updated.counts, { imported: 1, unchanged: 1, locked: 1, conflict: 1, salaryDrafts: 3 });
  assert.strictEqual(updated.workspace.months[january], locked);
  assert.equal(calculate(locked, locked.roster).people[0].pay.basic, 4900000);
  assert.strictEqual(updated.workspace.months[february].reviews, feb.reviews);
  assert.strictEqual(updated.workspace.months[february].exclusions, feb.exclusions);
  assert.equal(updated.workspace.months[february].rulesConfirmed, true);
  assert.deepEqual(updated.workspace.months[february].roster['001'],
    { basic: 3500000, allowance: 150000, epfAllowance: 100000, shift: { break: 45 } });
  assert.deepEqual(updated.workspace.roster['001'],
    { basic: 3500000, allowance: 300000, epfAllowance: 200000, shift: { break: 30 } });
  assert.deepEqual(Object.keys(updated.workspace.months[april].roster), ['001']);
  assert.strictEqual(updated.workspace.months[march].batch, first.months[march].batch);
  const repeat = applyAttendanceImport(updated.workspace,planAttendanceImport(replacement,updated.workspace),3500000);
  assert.equal(repeat.counts.imported, 0);
  assert.equal(repeat.counts.salaryDrafts, 0);
  assert.strictEqual(repeat.workspace.months[february], updated.workspace.months[february]);
  assert.strictEqual(repeat.workspace.months[january], locked);
});

test('single-month mode can update one matched ID across drafts and replace only a confirmed conflict', () => {
  const live = initialWorkspace('live');
  const jan = '2026-01', feb = '2026-02', mar = '2026-03';
  const source = importRows([...rowPair('001',jan), ...rowPair('002',jan), ...rowPair('001',feb), ...rowPair('002',mar)]);
  const first = applyAttendanceImport(live,planAttendanceImport(source,live),4200000).workspace;
  const change = importRows([...rowPair('001',feb), importPunch('001',feb,'18:00:00'), ...rowPair('002',mar)]);
  const plan = planAttendanceImport(change,first,feb);
  const updated = applyAttendanceImport(first,plan,3500000,true).workspace;
  assert.equal(updated.selected, feb);
  assert.equal(updated.months[feb].batch.punches.length, 3);
  assert.equal(updated.months[jan].roster['001'].basic, 3500000);
  assert.equal(updated.months[jan].roster['002'].basic, 4200000);
  assert.strictEqual(updated.months[mar], first.months[mar]);
  const noSalary = applyAttendanceImport(first,plan,null);
  assert.strictEqual(noSalary.workspace.months[feb], first.months[feb]);
  assert.equal(noSalary.counts.conflict, 1);
});
