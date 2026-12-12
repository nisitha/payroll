import { HEADER, DEFAULT_POLICY, parseAttendance, makeDraft, approve } from './payroll.mjs';

export const SYNTHETIC_CSV = '\uFEFF' + [HEADER,
  '"Sample, A",\'001,009,2026-11-02,08:30:00,NULL,1,5,0,0,1',
  '"Sample, A",\'001,009,2026-11-02,19:00:00,NULL,1,5,0,0,2',
  '"Sample, A",\'001,009,2026-11-02,19:00:00,NULL,1,5,0,0,2',
  '"Sample, A",002,009,2026-11-02,08:30:00,IN,1,5,0,0,4',
  '"Sample, A",002,009,2026-11-02,17:30:00,OUT,1,5,0,0,5',
  'Sample B,003,010,2026-11-03,08:29:00,NULL,1,5,0,0,6',
  'Sample B,003,010,2026-11-03,12:30:00,NULL,1,5,0,0,7',
  'Sample B,003,010,2026-11-03,17:31:00,NULL,1,5,0,0,8',
  'NULL,001,009,2026-11-03,09:00:00,NULL,1,5,0,0,9',
  ',,010,2026-11-03,09:00:00,NULL,1,5,0,0,10',
  'Sample C,,010,2026-11-03,09:00:00,NULL,1,5,0,0,11',
  'Sample D,004,010,2026-11-31,09:00:00,NULL,1,5,0,0,12',
  'Sample D,004,010,2026-12-01,08:30:00,IN,1,5,0,0,13',
  'Sample D,004,010,2026-12-01,17:30:00,OUT,1,5,0,0,14',
].join('\r\n');

export function initialWorkspace(key) {
  const workspace = { revision: 0, policy: structuredClone(DEFAULT_POLICY), roster: {}, months: {}, selected: '' };
  if (key !== 'demo') return workspace;
  const policy = { ...workspace.policy, infer: true };
  const roster = {
    '001': { basic: 6000000, allowance: 250000, epfAllowance: 250000, shift: {} },
    '002': { basic: 5400000, allowance: 0, epfAllowance: 0, shift: {} },
    '003': { basic: 5800000, allowance: 150000, epfAllowance: 150000, shift: {} },
  };
  const { months, unassigned } = parseAttendance(SYNTHETIC_CSV);
  const batch = months.get('2026-11');
  const draft = makeDraft({ ...batch, issues: [...batch.issues, ...unassigned.issues] }, policy);
  return { ...workspace, policy, roster, selected: '2026-11', months: { '2026-11': { ...draft, roster } } };
}

export function initialSampleWorkspace() {
  const sample = initialWorkspace('demo');
  const month = '2026-10';
  const csv = [HEADER,
    'Sample A,001,card-a,2026-10-05,08:30:00,IN,1,0,0,0,1',
    'Sample A,001,card-a,2026-10-05,19:00:00,OUT,1,0,0,0,2',
    'Sample B,002,card-b,2026-10-05,08:30:00,IN,1,0,0,0,3',
    'Sample B,002,card-b,2026-10-05,17:30:00,OUT,1,0,0,0,4',
  ].join('\n');
  const batch = parseAttendance(csv).months.get(month);
  const draft = { ...makeDraft(batch, sample.policy), rulesConfirmed:true, roster:sample.roster };
  const closed = approve(draft,sample.roster,'2026-11-01T04:00:00.000Z');
  return { ...sample, months:{ [month]:closed, ...sample.months } };
}