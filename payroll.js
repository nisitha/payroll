export const HEADER = 'sName,sJobNo,sCard,Date,Time,IN/OUT,ReadID,EventMainCode,EventSubCode,AttendanceStatus,SerialNo';
export const DEFAULT_SHIFT = { start: '08:30', end: '17:30', break: 60, days: [1,2,3,4,5] };
export const DEFAULT_POLICY = {
  shift: DEFAULT_SHIFT, divisor: 30, standard: 480, ot: 150, double: 200,
  rest: 'double', holiday: 'double', holidays: [], infer: true, arrival: 90, early: 90, repeatStart: 2,
  extension: 240, max: 840, otBasis: 'basic', epfBasis: 'fixed', etfBasis: 'gross',
  epfEmployee: 800, epfEmployer: 1200, etfEmployer: 300,
};
const { repeatStart: currentRepeatStart, ...previousDefaults } = DEFAULT_POLICY;
const LEGACY_DEFAULT_POLICY = { ...previousDefaults, infer: false, arrival: 60, epfBasis: 'gross' };

// Sri Lankan Full Moon Poya dates from the CBSL 2025 calendar and Gazettes 2438/22 and 2493/05.
const poyaByYear = {
  '2025':['01-13','02-12','03-13','04-12','05-12','06-10','07-10','08-08','09-07','10-06','11-05','12-04'],
  '2026':['01-03','02-01','03-02','04-01','05-01','05-30','06-29','07-29','08-27','09-26','10-25','11-24','12-23'],
  '2027':['01-22','02-20','03-22','04-20','05-19','06-18','07-18','08-16','09-15','10-15','11-13','12-13'],
};

export function poyaDates(month) {
  const year = month.slice(0,4);
  return (poyaByYear[year] || []).map(date => year + '-' + date).filter(date => date.startsWith(month + '-'));
}

export function groMarketPolicy(policy,month = '') {
  const manualDates = policy.groMarket && month ? policy.holidays.filter(date => date.startsWith(month + '-')) : [];
  return effectivePolicy({ ...policy, groMarket:true,
    holidays:[...new Set([...poyaDates(month),...manualDates])].sort() },true);
}

export function effectivePolicy(policy, rulesConfirmed = false) {
  const untouchedLegacy = !rulesConfirmed && policy.repeatStart == null &&
    Object.entries(LEGACY_DEFAULT_POLICY).every(([key, oldValue]) => key === 'shift' ?
      Object.entries(oldValue).every(([field, value]) => JSON.stringify(policy.shift[field]) === JSON.stringify(value)) :
      JSON.stringify(policy[key]) === JSON.stringify(oldValue));
  return {
    ...policy,
    ...(policy.groMarket ? { divisor:30, standard:480, ot:150, double:200,
      shift:{ ...policy.shift, break:60, days:[0,1,2,3,4,5,6] }, rest:'standard', holiday:'standard',
      otBasis:'basic', epfBasis:'basic', etfBasis:'basic' } : {}),
    repeatStart: policy.repeatStart ?? currentRepeatStart,
    ...(untouchedLegacy ? { infer: DEFAULT_POLICY.infer, arrival: DEFAULT_POLICY.arrival } : {}),
  };
}

function csvRows(source) {
  const rows = [];
  let row = [], value = '', state = 'plain';
  source = source.replace(/^\uFEFF/, '');
  for (let i = 0; i <= source.length; i++) {
    const char = source[i];
    if (state === 'quoted') {
      if (char === undefined) throw Error('A quoted CSV field is unfinished.');
      if (char === '"' && source[i + 1] === '"') { value += '"'; i++; }
      else if (char === '"') state = 'closed';
      else value += char;
    } else if (char === ',' || char === '\r' || char === '\n' || char === undefined) {
      row.push(value);
      value = '';
      state = 'plain';
      if (char !== ',') {
        if (row.length > 1 || row[0] !== '') rows.push(row);
        row = [];
        if (char === '\r' && source[i+1] === '\n') i++;
      }
    } else if (char === '"' && state === 'plain' && value === '') {
      state = 'quoted';
    } else {
      if (state === 'closed' || char === '"') throw Error('CSV quoting is invalid near record ' + (rows.length + 1) + '.');
      value += char;
    }
  }
  return rows;
}

const clean = (value = '') => value.trim().replace(/^'/, '').trim().normalize('NFC');
const blank = value => !value || /^null$/i.test(value);
export function validDate(date) {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date)) &&
    new Date(date).toISOString().slice(0, 10) === date;
}
const validTime = time => /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(time);
function seconds(time) {
  const [h,m,s = 0] = time.split(':').map(Number);
  return h * 3600 + m * 60 + s;
}
const dateOffset = date => Date.parse(date) / 1000;
export function coverage(batch) {
  return {
    employees: new Set(batch.punches.map(p => p.id)).size,
    days: new Set(batch.punches.map(p => p.date)).size,
    punches: batch.punches.length,
    excluded: batch.excluded,
    duplicates: batch.duplicates,
    flagged: batch.issues.length,
  };
}

export function parseAttendance(text) {
  const [head, ...records] = csvRows(text);
  if (head?.length !== 11 || head.map(clean).join(',') !== HEADER) throw Error('The header does not match the attendance device export.');
  const months = new Map(), unassigned = { excluded: 0, issues: [] };
  const seen = new Map(), namesByID = new Map();
  for (const [index, record] of records.entries()) {
    const [name, id, , date, time, rawDirection] = record.map(clean);
    let batch = unassigned;
    if (validDate(date)) {
      const month = date.slice(0, 7);
      if (!months.has(month)) months.set(month, { punches: [], excluded: 0, duplicates: 0, issues: [] });
      batch = months.get(month);
    }
    if (blank(name)) { batch.excluded++; continue; }
    if (record.length === 11 && !blank(name) && !blank(id)) {
      if (!namesByID.has(id)) namesByID.set(id, new Set());
      namesByID.get(id).add(name);
    }
    let reason;
    if (record.length !== 11) reason = 'Expected 11 fields';
    else if (blank(id)) reason = 'Named record has no job ID';
    else if (!validDate(date)) reason = 'Invalid calendar date';
    else if (!validTime(time)) reason = 'Invalid punch time';
    const direction = blank(rawDirection) ? '' : rawDirection.toUpperCase();
    if (!reason && direction && !['IN','OUT'].includes(direction)) reason = 'Unrecognized IN/OUT value';
    if (reason) {
      batch.issues.push({ record: index + 2, name: name || '', id: blank(id) ? '' : id, date: date || '', time: time || '', reason });
      continue;
    }
    const key = JSON.stringify([id, name, date, time, direction]);
    const first = seen.get(key);
    if (first) { batch.duplicates++; first.exactRepeats = (first.exactRepeats || 0) + 1; continue; }
    const punch = { id, name, date, time, direction };
    seen.set(key,punch);
    batch.punches.push(punch);
  }
  for (const batch of months.values()) {
    batch.punches.sort((a,b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    batch.names = Object.fromEntries([...new Set(batch.punches.map(punch => punch.id))]
      .map(id => [id, [...namesByID.get(id)].sort()]));
  }
  return { months, unassigned, total: records.length };
}

export function effectiveShift(person, policy) {
  return { ...policy.shift, ...person?.shift };
}

export function requiresEPFBasisReview(policy) {
  return !['basic', 'fixed'].includes(policy.epfBasis);
}

export function legacyApprovedEPF(draft) {
  return !!draft?.snapshot && requiresEPFBasisReview(draft.snapshot.policy || draft.policy);
}

function automatic(punches, shift, policy) {
  const ignoredRepeats = [];
  const incomplete = exception => ({ exception, ignoredRepeats });
  if (!punches.length) return incomplete('No valid punches');
  const plannedStart = seconds(shift.start), plannedEnd = seconds(shift.end);
  if (!policy.groMarket && plannedEnd <= plannedStart) return incomplete('Overnight shift requires review');
  const [first] = punches;
  const start = seconds(first.time);
  let endIndex = 1;
  const nearStart = Math.abs(start - plannedStart) <= policy.arrival * 60;
  if (nearStart && policy.repeatStart > 0 && (first.direction === 'IN' || (!first.direction && policy.infer))) {
    for (const punch of punches.slice(1)) {
      if (seconds(punch.time) - start > policy.repeatStart * 60 || punch.direction === 'OUT') break;
      ignoredRepeats.push(punch);
      endIndex++;
    }
  }
  if (endIndex === punches.length) return incomplete(first.direction === 'OUT' ? 'Missing IN punch' : 'Missing OUT punch');
  if (endIndex !== punches.length - 1) return incomplete('Multiple punches');
  const last = punches[endIndex], end = seconds(last.time);
  if (first.direction === 'OUT' || last.direction === 'IN') return incomplete('IN/OUT sequence requires review');
  if (start >= end || Math.floor((end - start) / 60) <= shift.break || end - start > policy.max * 60) {
    return incomplete('Punch span is outside the allowed duration');
  }
  const explicit = first.direction === 'IN' && last.direction === 'OUT';
  if (policy.groMarket ? !explicit && !nearStart :
    !nearStart || end < plannedEnd - policy.early * 60 || end > plannedEnd + policy.extension * 60) {
    return incomplete('Punches are outside the shift window');
  }
  if (!explicit && !policy.infer) return incomplete('Direction is unknown');
  return { ignoredRepeats, interval: { start, end, break: shift.break,
    source: explicit ? 'Explicit IN/OUT' : 'Two-punch inference' } };
}

export function manualInterval({ start, end, next, pause, reason }, month, date) {
  if (!reason?.trim()) throw Error('Enter a reason for the review.');
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(start) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(end) ||
      !Number.isInteger(pause) || pause < 0) throw Error('Enter valid start, end and break values.');
  const from = seconds(start), until = seconds(end) + (next ? 86400 : 0);
  if (until - from > 86400 || until - from <= pause * 60) throw Error('Worked time must be positive and the span cannot exceed 24 hours.');
  if (until > 86400 && new Date((dateOffset(date) + 86400) * 1000).toISOString().slice(0,7) !== month) {
    throw Error('Split this shift at midnight and review the portion in each payroll month separately.');
  }
  return { start: from, end: until, break: pause, source: 'Manual review', reason: reason.trim() };
}

function classify(day, interval, shift, policy) {
  const weekday = new Date(day.date).getUTCDay();
  if (policy.groMarket) {
    const standard = weekday === 6 ? 240 : 480;
    const excess = Math.max(0, day.worked - standard);
    return { regular:Math.min(day.worked,standard), ot:Math.min(excess,180), double:Math.max(0,excess - 180) };
  }
  const holiday = policy.holidays.includes(day.date);
  const rest = !shift.days.includes(weekday);
  const mode = holiday ? policy.holiday : rest ? policy.rest : 'standard';
  if (mode === 'double') return { regular: 0, ot: 0, double: day.worked };
  if (mode === 'ot') return { regular: 0, ot: day.worked, double: 0 };
  let plannedStart = seconds(shift.start), plannedEnd = seconds(shift.end);
  if (plannedEnd <= plannedStart) {
    if (interval.start < plannedEnd && interval.end <= plannedStart) plannedStart -= 86400;
    else plannedEnd += 86400;
  }
  const inside = Math.floor(Math.max(0, Math.min(interval.end, plannedEnd) - Math.max(interval.start, plannedStart)) / 60);
  const after = Math.floor(Math.max(0, interval.end - Math.max(interval.start, plannedEnd)) / 60);
  const breakInShift = Math.min(inside, interval.break);
  return { regular: Math.min(policy.standard, inside - breakInShift),
    ot: Math.max(0, after - (interval.break - breakInShift)), double: 0 };
}

export const ADJUSTMENT_TYPES = {
  allowance:'Extra allowance', leaveAllowance:'Leave Allowance', salesAllowance:'Sales Allowance',
  bonus:'Bonus', earnings:'Other earnings', advance:'Advance recovery', deduction:'Other deduction',
};
export const LEAVE_TYPES = { paid:'Paid leave', unpaid:'Unpaid leave', nopay:'No-pay' };
const incomeType = type => ['allowance','leaveAllowance','salesAllowance','bonus','earnings'].includes(type);
const ledgerAmount = amount => Number.isSafeInteger(amount) && amount >= 0 && amount <= 1e9;
const reasonValid = reason => typeof reason === 'string' && reason.trim().length > 0 && reason.length <= 500;
const isoStamp = stamp => typeof stamp === 'string' && stamp.length <= 40 && !Number.isNaN(Date.parse(stamp));
export const leaveValid = entry => entry && Object.hasOwn(LEAVE_TYPES,entry.kind) && ledgerAmount(entry.amount) &&
  (entry.days == null || [0.5,1].includes(entry.days)) &&
  (entry.kind !== 'paid' || entry.amount === 0) && reasonValid(entry.reason);
export const adjustmentValid = entry => entry && Object.hasOwn(ADJUSTMENT_TYPES,entry.kind) && ledgerAmount(entry.amount) &&
  entry.amount > 0 && typeof entry.reason === 'string' && entry.reason.length <= 500 &&
  ['ot','epf','etf'].every(key => typeof entry[key] === 'boolean') &&
  (incomeType(entry.kind) || !entry.ot && !entry.epf && !entry.etf) && (entry.kind !== 'bonus' || !entry.epf) &&
  isoStamp(entry.recordedAt) && (entry.voidReason == null && entry.voidedAt == null ||
    reasonValid(entry.voidReason) && isoStamp(entry.voidedAt));

function assertDraftEmployee(draft,id) {
  if (draft.snapshot) throw Error('Approved payroll is locked.');
  if (!draft.batch.punches.some(punch => punch.id === id) && !Object.hasOwn(draft.manualPunches || {},id) &&
    !Object.hasOwn(draft.reviewNames || {},id)) throw Error('Choose an employee from this month.');
}

export function updateLeave(draft,month,id,date,entry) {
  assertDraftEmployee(draft,id);
  if (!validDate(date) || !date.startsWith(month + '-') || entry !== null && !leaveValid(entry)) {
    throw Error('Enter a valid date, leave decision, amount and reason.');
  }
  const byId = draft.leave || {};
  const days = { ...(Object.hasOwn(byId,id) ? byId[id] : {}) };
  if (entry === null) delete days[date];
  else days[date] = entry;
  return { ...draft, leave:{ ...byId,[id]:days } };
}

export function addAdjustment(draft,id,input,now = new Date().toISOString()) {
  assertDraftEmployee(draft,id);
  const entry = { ...input, reason:input.reason ?? '', recordedAt:now };
  if (!adjustmentValid(entry)) throw Error('Enter a positive amount and permitted earnings bases. An optional reason can be up to 500 characters.');
  const byId = draft.adjustments || {};
  const previous = Object.hasOwn(byId,id) ? byId[id] : [];
  return { ...draft, adjustments:{ ...byId,[id]:[...previous,entry] } };
}

export function voidAdjustment(draft,id,index,reason,now = new Date().toISOString()) {
  assertDraftEmployee(draft,id);
  const byId = draft.adjustments || {};
  const previous = Object.hasOwn(byId,id) ? byId[id] : [];
  if (!previous[index] || previous[index].voidReason || !reasonValid(reason)) throw Error('Choose an adjustment and give a reason for voiding it.');
  return { ...draft, adjustments:{ ...byId, [id]:previous.map((entry,i) =>
    i === index ? { ...entry, voidReason:reason, voidedAt:now } : entry) } };
}

function earnings(person, counts, policy, adjustments, leaveDeduction, { saturdayMinutes, poyaDays, workedDates }) {
  const { basic, allowance } = person;
  const fixed = basic + allowance;
  const enabled = adjustments.filter(entry => !entry.voidReason);
  const sum = test => enabled.reduce((total,entry) => total + (test(entry) ? entry.amount : 0),0);
  const additionalEarnings = sum(entry => incomeType(entry.kind));
  const advances = sum(entry => entry.kind === 'advance');
  const otherDeductions = sum(entry => entry.kind === 'deduction');
  const otBasis = policy.groMarket ? basic : (policy.otBasis === 'fixed' ? fixed : basic) + sum(entry => entry.ot);
  const hourlyDenominator = BigInt(policy.divisor * policy.standard * 100);
  const round = (num, den) => Number((num + den / 2n) / den);
  const overtime = round(BigInt(otBasis) * BigInt(counts.ot) * BigInt(policy.ot), hourlyDenominator);
  const doubleOvertime = round(BigInt(otBasis) * BigInt(counts.double) * BigInt(policy.double), hourlyDenominator);
  const legacyGross = fixed + overtime + doubleOvertime;
  const saturdayOvertime = round(BigInt(otBasis) * BigInt(saturdayMinutes) * BigInt(policy.ot), hourlyDenominator);
  const poyaPay = round(BigInt(basic) * BigInt(poyaDays),30n);
  const attendanceAllowance = policy.groMarket ? round(1000000n * BigInt(Math.min(workedDates,26)),26n) : 0;
  const gross = legacyGross + additionalEarnings + saturdayOvertime + poyaPay + attendanceAllowance;
  const bases = { basic, fixed, gross:legacyGross };
  const epfBase = basic + (policy.epfBasis === 'basic' ? 0 : (person.epfAllowance ?? 0) + sum(entry => entry.epf));
  const etfBase = policy.groMarket ? basic : bases[policy.etfBasis] + sum(entry => entry.etf);
  const contribution = (base, bp) => round(BigInt(base) * BigInt(bp), 10000n);
  const employeeEPF = contribution(epfBase, policy.epfEmployee);
  const employerEPF = contribution(epfBase, policy.epfEmployer);
  const employerETF = contribution(etfBase, policy.etfEmployer);
  return { basic, allowance, otBasis, epfBase, etfBase, overtime, doubleOvertime, gross, additionalEarnings,
    ...(policy.groMarket ? { saturdayOvertime, saturdayMinutes, poyaPay, poyaDays, workedDates, attendanceAllowance,
      leaveAllowance:sum(entry => entry.kind === 'leaveAllowance'), salesAllowance:sum(entry => entry.kind === 'salesAllowance') } : {}),
    advances, otherDeductions, leaveDeduction, employeeEPF, employerEPF, employerETF,
    net: gross - employeeEPF - leaveDeduction - advances - otherDeductions, cost: gross + employerEPF + employerETF };
}

export function calculate(draft, roster) {
  if (draft.snapshot) return draft.snapshot.result;
  const { batch, reviews, identity, exclusions } = draft;
  const policy = effectivePolicy(draft.policy, draft.rulesConfirmed);
  const byID = new Map();
  const getEntry = (id,name) => {
    if (!byID.has(id)) byID.set(id,{ id, names:new Set(), days:new Map() });
    const entry = byID.get(id);
    entry.names.add(name);
    return entry;
  };
  const record = punch => {
    const entry = getEntry(punch.id,punch.name);
    if (!entry.days.has(punch.date)) entry.days.set(punch.date, []);
    entry.days.get(punch.date).push(punch);
  };
  for (const punch of batch.punches) record(punch);
  for (const [id, value] of Object.entries(draft.manualPunches || {})) {
    if (!byID.has(id) && !Object.values(value.dates).some(punches => punches.some(punch => !punch.voidReason))) continue;
    for (const [date,punches] of Object.entries(value.dates)) {
      for (const punch of punches) record({ ...punch, id, name:value.name, date, source:'Manual entry' });
    }
  }
  for (const [id,name] of Object.entries(draft.reviewNames || {})) {
    if (Object.keys(reviews[id] || {}).length && !byID.has(id)) getEntry(id,name);
  }
  const issues = batch.issues.map((issue, index) => ({ ...issue, index, resolution: exclusions[index] }));
  const people = [];
  for (const entry of byID.values()) {
    const person = Object.hasOwn(roster, entry.id) ? roster[entry.id] : null;
    const shift = effectiveShift(person, policy);
    if (policy.groMarket) shift.break = 60;
    const deviceNames = batch.names && Object.hasOwn(batch.names,entry.id) ? batch.names[entry.id] : [];
    const names = [...new Set([...entry.names,...deviceNames])].sort();
    const resolution = Object.hasOwn(identity, entry.id) ? identity[entry.id] : null;
    const identityPending = names.length > 1 && (!resolution?.reason || !names.includes(resolution.name));
    const reviewsForPerson = Object.hasOwn(reviews, entry.id) ? reviews[entry.id] : {};
    const leaveForPerson = Object.hasOwn(draft.leave || {},entry.id) ? draft.leave[entry.id] : {};
    const adjustments = Object.hasOwn(draft.adjustments || {},entry.id) ? draft.adjustments[entry.id] : [];
    const dates = new Set([...entry.days.keys(), ...Object.keys(reviewsForPerson), ...Object.keys(leaveForPerson)]);
    const days = [...dates].sort().map(date => {
      const observed = (entry.days.get(date) || []).sort((a,b) => a.time.localeCompare(b.time));
      const live = observed.filter(punch => !punch.voidReason);
      const manualTimes = new Set(live.filter(punch => punch.source === 'Manual entry').map(punch => punch.time));
      const candidates = live.filter(punch => punch.direction || !manualTimes.has(punch.time));
      const punches = resolution && !identityPending || manualTimes.size ? [...new Map(candidates.map(punch =>
        [JSON.stringify([punch.time, punch.direction]), punch])).values()] : candidates;
      const review = reviewsForPerson[date];
      const leave = leaveForPerson[date];
      const recheck = Object.hasOwn(draft.reviewRecheck || {},entry.id) && draft.reviewRecheck[entry.id].includes(date);
      const outcome = recheck ? { exception:'Punch evidence changed. Review saved attendance again.' } :
        leave && !(policy.groMarket && leave.days === 0.5) ? { exception: !review?.skip && (live.length || review) ?
          'Leave conflicts with attendance. Review the punches or remove the leave entry.' : '' } :
        review ? { interval: review.skip ? null : review } : live.length ? automatic(punches, shift, policy) : {};
      if (!review && outcome.interval && manualTimes.size) {
        outcome.interval.source = outcome.interval.source === 'Explicit IN/OUT' ? 'Manual / device IN/OUT' : 'Manual / device inference';
      }
      return { date, punches: observed, review, leave, interval: outcome.interval || null, ignoredRepeats: outcome.ignoredRepeats || [],
        exception: outcome.exception || '', worked: null, counts: { regular: 0, ot: 0, double: 0 } };
    });
    const intervals = days.filter(day => day.interval).map(day => ({
      day, start: dateOffset(day.date) + day.interval.start, end: dateOffset(day.date) + day.interval.end,
    })).sort((a,b) => a.start - b.start);
    for (let i = 0; i < intervals.length; i++) {
      for (let j = i + 1; j < intervals.length && intervals[j].start < intervals[i].end; j++) {
        intervals[i].day.exception = intervals[j].day.exception = 'Reviewed interval overlaps another work date';
      }
    }
    const counts = { regular: 0, ot: 0, double: 0 };
    let saturdayMinutes = 0;
    let poyaDays = 0;
    let workedDates = 0;
    for (const day of days) {
      if (!day.interval || day.exception || identityPending) continue;
      day.worked = Math.floor((day.interval.end - day.interval.start) / 60) - day.interval.break;
      day.counts = classify(day, day.interval, shift, policy);
      for (const key of Object.keys(counts)) counts[key] += day.counts[key];
      if (policy.groMarket) {
        if (day.worked > 0) workedDates++;
        const saturday = new Date(day.date).getUTCDay() === 6;
        if (day.worked >= (saturday ? 240 : 480)) {
          if (saturday) saturdayMinutes += 180;
          if (policy.holidays.includes(day.date)) poyaDays++;
        }
      }
    }
    const epfAllowancePending = !!person && policy.epfBasis !== 'basic' && person.allowance > 0 && person.epfAllowance == null;
    const validLeave = days.filter(day => day.leave && !day.exception).map(day => day.leave);
    const paidLeave = validLeave.reduce((total,leave) => total + (leave.kind === 'paid' ? leave.days ?? 1 : 0),0);
    const leaveDeduction = validLeave.reduce((sum,leave) => sum + (policy.groMarket && person && leave.kind === 'nopay'
      ? Math.round(person.basic * (leave.days ?? 1) / 30) : leave.amount),0);
    const pay = person && !identityPending ?
      earnings(person,counts,policy,adjustments,leaveDeduction,{ saturdayMinutes,poyaDays,workedDates }) : null;
    let paymentException = pay && pay.net < 0 ? 'Deductions exceed available pay.' : '';
    if (policy.groMarket && paidLeave > 4) {
      paymentException = 'Paid leave exceeds 4 days. Record approved extra leave as no-pay.';
    } else if (policy.groMarket && paidLeave < 4 && validLeave.some(leave => leave.kind === 'nopay')) {
      paymentException = 'Use the 4 paid leave days before recording no-pay leave.';
    }
    people.push({ id: entry.id, name: identityPending ? 'Identity needs review' : resolution?.name || names[0], names, identityPending,
      identityResolution: resolution, shift, person, counts, days, epfAllowancePending,
      adjustments, paymentException, pay, ...(policy.groMarket ? { paidLeave } : {}) });
  }
  const unresolved = issues.filter(issue => !issue.resolution).length + people.reduce((total, person) =>
    total + Number(person.identityPending) + Number(!!person.paymentException) + person.days.filter(day => day.exception).length, 0);
  const missing = people.filter(person => !person.person).length;
  const pendingEPFAllowances = people.filter(person => person.epfAllowancePending).length;
  const rulesConfirmed = draft.rulesConfirmed && !requiresEPFBasisReview(policy);
  return { people, issues, unresolved, missing, pendingEPFAllowances, rulesConfirmed,
    ready: people.length > 0 && !unresolved && !missing && !pendingEPFAllowances && rulesConfirmed };
}

export function makeDraft(batch, policy, prior) {
  if (prior?.snapshot) throw Error('Approved payroll is locked.');
  if (prior && JSON.stringify(prior.batch) === JSON.stringify(batch)) return prior;
  if (prior) return refreshAttendance(prior,batch);
  return { batch, policy: structuredClone({
    ...effectivePolicy(policy), epfBasis: requiresEPFBasisReview(policy) ? DEFAULT_POLICY.epfBasis : policy.epfBasis,
  }), rulesConfirmed: false, reviews: {}, identity: {}, exclusions: {}, snapshot: null };
}

const punchKey = punch => JSON.stringify([punch.id,punch.name,punch.date,punch.time,punch.direction]);
const issueKey = issue => JSON.stringify([issue.name,issue.id,issue.date,issue.time,issue.reason]);
function refreshAttendance(prior,batch) {
  const dates = punches => {
    const index = new Map();
    for (const punch of punches) {
      const key = JSON.stringify([punch.id,punch.date]);
      if (!index.has(key)) index.set(key,[]);
      index.get(key).push(punchKey(punch));
    }
    return index;
  };
  const before = dates(prior.batch.punches), after = dates(batch.punches);
  const reviewRecheck = { ...prior.reviewRecheck }, reviewNames = { ...prior.reviewNames };
  for (const [id,reviews] of Object.entries(prior.reviews)) {
    const changed = Object.keys(reviews).filter(date => {
      const key = JSON.stringify([id,date]);
      return JSON.stringify((before.get(key) || []).sort()) !== JSON.stringify((after.get(key) || []).sort());
    });
    Object.defineProperty(reviewRecheck,id,{ value:[...new Set([...(Object.hasOwn(reviewRecheck,id) ? reviewRecheck[id] : []),...changed])],
      enumerable:true,writable:true,configurable:true });
    const names = [...new Set(prior.batch.punches.filter(punch => punch.id === id).map(punch => punch.name))];
    if (names.length === 1) Object.defineProperty(reviewNames,id,{value:names[0],enumerable:true,writable:true,configurable:true});
  }
  const identity = Object.fromEntries(Object.entries(prior.identity).filter(([id]) => {
    const nameSet = value => [...new Set([...(Object.hasOwn(value.names || {},id) ? value.names[id] : []),
      ...value.punches.filter(punch => punch.id === id).map(punch => punch.name)])].sort();
    return JSON.stringify(nameSet(batch)) === JSON.stringify(nameSet(prior.batch));
  }));
  const reviewedIssues = new Map();
  for (const [index,issue] of prior.batch.issues.entries()) {
    const key = issueKey(issue);
    reviewedIssues.set(key,reviewedIssues.has(key) ? null : prior.exclusions[index]);
  }
  const exclusions = Object.fromEntries(batch.issues.flatMap((issue,index) => {
    const resolution = reviewedIssues.get(issueKey(issue));
    return resolution ? [[index,resolution]] : [];
  }));
  return { ...prior, batch, rulesConfirmed:false, reviewRecheck, reviewNames, identity, exclusions };
}

function changeManualPunch(draft,input,entry) {
  if (draft.snapshot) throw Error('Approved payroll is locked.');
  const { id,name,date } = input;
  const groups = draft.manualPunches || {};
  const group = Object.hasOwn(groups,id) ? groups[id] : { name, dates:{} };
  if (group.name !== name) throw Error('This job ID already has a different manual name in this month.');
  const original = group.dates[date] || [];
  const punches = entry(original);
  const existing = Object.hasOwn(draft.reviews,id) && !!draft.reviews[id][date];
  const pending = Object.hasOwn(draft.reviewRecheck || {},id) ? draft.reviewRecheck[id] : [];
  return { ...draft, manualPunches:{ ...groups, [id]:{ ...group, dates:{ ...group.dates, [date]:punches } } },
    ...(existing ? { reviewRecheck:{ ...draft.reviewRecheck, [id]:[...new Set([...pending,date])] } } : {}) };
}

export function addManualPunch(workspace,input,now = new Date().toISOString()) {
  const { date, direction } = input;
  const id = String(input.id ?? '').trim().normalize('NFC'), name = String(input.name ?? '').trim().normalize('NFC');
  const reason = String(input.reason ?? '').trim();
  const time = /^\d{2}:\d{2}$/.test(input.time) ? input.time + ':00' : input.time;
  if (!validDate(date) || blank(name) || blank(id) || id.length > 1000 || name.length > 1000 ||
    ['__proto__','prototype','constructor'].includes(id) || !validTime(time) ||
    !['IN','OUT'].includes(direction) || reason.length > 500) throw Error('Enter a valid date, employee and punch time. The optional reason can be up to 500 characters.');
  const month = date.slice(0,7);
  const policy = workspace.policy.groMarket ? groMarketPolicy(workspace.policy,month) : workspace.policy;
  const draft = workspace.months[month] || { ...makeDraft({ punches:[], issues:[], excluded:0, duplicates:0 },policy), roster:{} };
  const updated = changeManualPunch(draft,{ id,name,date },original => {
    if (original.some(p => !p.voidReason && p.direction === direction && p.time === time)) {
      throw Error('That manual punch is already recorded.');
    }
    return [...original,{ time,direction,reason,recordedAt:now }];
  });
  if (!Object.hasOwn(updated.roster,id) && Object.hasOwn(workspace.roster,id)) updated.roster = { ...updated.roster,[id]:workspace.roster[id] };
  return { ...workspace, selected:month, months:{ ...workspace.months,[month]:updated } };
}

export function addManualPunchTimes(workspace,input) {
  const { inTime, outTime } = input;
  if (!inTime && !outTime) throw Error('Enter an IN time, an OUT time, or both.');
  const withIn = inTime ? addManualPunch(workspace,{ ...input, direction:'IN', time:inTime }) : workspace;
  const updated = outTime ? addManualPunch(withIn,{ ...input, direction:'OUT', time:outTime }) : withIn;
  if (inTime && outTime && seconds(outTime) <= seconds(inTime)) {
    throw Error('For punches on the same date, OUT must be after IN.');
  }
  return updated;
}

export function voidManualPunch(draft,id,date,index,reason,now = new Date().toISOString()) {
  const group = Object.hasOwn(draft.manualPunches || {},id) && draft.manualPunches[id];
  const punch = group && group.dates[date]?.[index];
  reason = reason.trim();
  if (!punch || punch.voidReason || !reason || reason.length > 500) throw Error('Choose a manual punch and enter a reason for voiding it.');
  return changeManualPunch(draft,{ id,name:group.name,date },original =>
    original.map((value,i) => i === index ? { ...value, voidReason:reason, voidedAt:now } : value));
}

function importSignature(batch) {
  const punches = batch.punches.map(punchKey).sort();
  const issues = batch.issues.map(issueKey).sort();
  const nameConflicts = Object.entries(batch.names || {}).filter(([, names]) => names.length > 1)
    .map(([id, names]) => JSON.stringify([id, [...names].sort()])).sort();
  return JSON.stringify([punches, issues, nameConflicts]);
}

export function planAttendanceImport(parsed, workspace, selectedMonth = '') {
  const keys = selectedMonth ? [selectedMonth] : [...parsed.months.keys()].sort();
  const ids = new Set();
  const entries = keys.map((month, index) => {
    const detected = parsed.months.get(month);
    if (!detected) throw Error('Choose a detected month.');
    // Records with an invalid date belong to one review queue per upload.
    const batch = index === 0 && parsed.unassigned.issues.length ?
      { ...detected, issues: [...detected.issues, ...parsed.unassigned.issues] } : detected;
    for (const punch of batch.punches) ids.add(punch.id);
    const prior = workspace.months[month];
    const status = prior?.snapshot ? 'locked' : !prior ? 'new' :
      importSignature(prior.batch) === importSignature(batch) ? 'unchanged' : 'conflict';
    return { month, batch, status };
  });
  return { entries, ids, selectedMonth };
}

export function applyAttendanceImport(workspace, plan, basic, replace = false) {
  if (!plan.entries.length) throw Error('Choose at least one detected month.');
  if (basic != null && (!Number.isSafeInteger(basic) || basic < 1 || basic > 1e9)) {
    throw Error('Enter a valid basic monthly salary.');
  }
  const months = { ...workspace.months };
  const counts = { imported: 0, unchanged: 0, locked: 0, conflict: 0, salaryDrafts: 0 };
  const setBasic = (person, inherited) => ({
    ...(person || inherited || { allowance: 0, epfAllowance: 0, shift: {} }), basic,
  });
  const roster = basic == null ? workspace.roster : { ...workspace.roster, ...Object.fromEntries(
    [...plan.ids].map(id => [id, setBasic(Object.hasOwn(workspace.roster, id) ? workspace.roster[id] : null)]),
  ) };
  for (const { month, batch, status } of plan.entries) {
    const prior = months[month];
    const replacing = replace && plan.selectedMonth === month && status === 'conflict';
    if (status !== 'new' && !replacing) { counts[status]++; continue; }
    const ids = new Set([...batch.punches.map(punch => punch.id),...Object.keys(prior?.manualPunches || {}),...Object.keys(prior?.reviews || {})]);
    const saved = { ...workspace.roster, ...prior?.roster };
    const localRoster = Object.fromEntries([...ids].filter(id => Object.hasOwn(saved, id)).map(id => [id, saved[id]]));
    const policy = workspace.policy.groMarket ? groMarketPolicy(workspace.policy,month) : workspace.policy;
    months[month] = { ...makeDraft(batch, policy, prior), roster: localRoster };
    counts.imported++;
  }
  if (basic != null) {
    for (const [month, draft] of Object.entries(months)) {
      if (draft.snapshot) continue;
      const ids = new Set([...draft.batch.punches.map(punch => punch.id),...Object.keys(draft.manualPunches || {})]);
      const updates = [];
      for (const id of ids) {
        if (!plan.ids.has(id)) continue;
        const person = Object.hasOwn(draft.roster, id) ? draft.roster[id] : null;
        if (person?.basic !== basic) updates.push([id, setBasic(person, roster[id])]);
      }
      if (updates.length) {
        months[month] = { ...draft, roster: { ...draft.roster, ...Object.fromEntries(updates) } };
        counts.salaryDrafts++;
      }
    }
  }
  const selected = plan.selectedMonth || workspace.selected || plan.entries[0].month;
  return { workspace: { ...workspace, selected, months, roster }, counts };
}

export function approve(draft, roster, time = new Date().toISOString()) {
  if (draft.snapshot) throw Error('Payroll has already been approved.');
  const result = calculate(draft, roster);
  if (!result.ready) throw Error('Resolve all exceptions, complete the roster and confirm policy before approval.');
  return { ...draft, snapshot: structuredClone({ approvedAt: time, policy: effectivePolicy(draft.policy, draft.rulesConfirmed), result }) };
}

export function payrollRegister(workspace, from = '', to = '') {
  if ((from && !validDate(from + '-01')) || (to && !validDate(to + '-01')) || (from && to && from > to)) {
    throw Error('Choose a valid date range.');
  }
  return Object.entries(workspace.months).sort(([a],[b]) => a.localeCompare(b))
    .filter(([month]) => (!from || month >= from) && (!to || month <= to))
    .map(([month,draft]) => {
      const result = calculate(draft,draft.roster);
      const people = result.people.map(person => ({ id:person.id, name:person.name, ...person.counts,
        overtime:person.pay?.overtime, doubleOvertime:person.pay?.doubleOvertime,
        gross:person.pay?.gross, epf:person.pay?.employeeEPF, net:person.pay?.net }));
      const totaled = key => people.reduce((total,person) =>
        Number.isSafeInteger(person[key]) ? (total ?? 0) + person[key] : total,null);
      return { month, approved:!!draft.snapshot, unresolved:result.unresolved, people,
        calculated:people.filter(person => Number.isSafeInteger(person.net)).length,
        totals:Object.fromEntries(['regular','ot','double','overtime','doubleOvertime','gross','epf','net']
          .map(key => [key,totaled(key)])) };
    });
}
