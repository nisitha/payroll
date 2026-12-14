export async function openStore() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('suneth-payroll-v1', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('workspaces');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function loadWorkspace(db, key) {
  return new Promise((resolve, reject) => {
    const request = db.transaction('workspaces').objectStore('workspaces').get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function saveWorkspace(db, key, workspace) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('workspaces', 'readwrite', { durability: 'strict' });
    const store = transaction.objectStore('workspaces');
    const request = store.get(key);
    const revision = workspace.revision + 1;
    let conflict = false;
    request.onsuccess = () => {
      if ((request.result?.revision ?? 0) !== workspace.revision) {
        conflict = true;
        transaction.abort();
        return;
      }
      store.put({ ...workspace, revision }, key);
    };
    transaction.oncomplete = () => resolve({ ...workspace, revision });
    transaction.onabort = () => reject(conflict ? Error('This workspace changed in another tab. Reload before saving again.') : transaction.error);
    transaction.onerror = () => reject(transaction.error);
  });
}
import { validDate, leaveValid, adjustmentValid } from './payroll.mjs';


const BACKUP_FORMAT = 'suneth-payroll-workspace';
export const MAX_BACKUP_BYTES = 20_000_000;
const MAX_AMOUNT = Number.MAX_SAFE_INTEGER;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const string = (value, max = 1000) => typeof value === 'string' && value.length <= max;
const integer = (value, min = 0, max = MAX_AMOUNT) => Number.isSafeInteger(value) && value >= min && value <= max;
const monthKey = value => string(value,7) && validDate(value + '-01');
const time = (value, withSeconds = false) => string(value,8) && (withSeconds ?
  /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/ : /^(?:[01]\d|2[0-3]):[0-5]\d$/).test(value);
const choice = (value, choices) => choices.includes(value);
const dictionary = (value, check) => object(value) && Object.entries(value).every(([key, item]) => check(item, key));
const list = (value, check) => Array.isArray(value) && value.every(check);
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

export function readPNG(logo) {
  const prefix = 'data:image/png;base64,';
  if (!string(logo,420000) || !logo.startsWith(prefix)) throw Error('The company logo must be a PNG.');
  let bytes;
  try { bytes = Uint8Array.from(atob(logo.slice(prefix.length)), char => char.charCodeAt(0)); }
  catch { throw Error('The company logo is not valid PNG data.'); }
  if (bytes.length < 33 || ![137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82].every((byte,index) => bytes[index] === byte)) {
    throw Error('The company logo is not valid PNG data.');
  }
  const header = new DataView(bytes.buffer);
  const width = header.getUint32(16), height = header.getUint32(20);
  if (!integer(width,1,1024) || !integer(height,1,1024)) throw Error('Use a PNG logo up to 1024 × 1024 pixels.');
  return { bytes, width, height };
}

export const COMPANY_DETAIL_LIMITS = { address:200, email:100, phones:80, registration:50 };

function brandingValid(value) {
  if (value == null) return true;
  if (!object(value) || !string(value.name,100) || (value.logo && !value.name.trim())) return false;
  if (!Object.entries(COMPANY_DETAIL_LIMITS).every(([key,max]) => value[key] == null || string(value[key],max))) return false;
  if (!value.logo) return value.logo === '' || value.logo == null;
  try { readPNG(value.logo); return true; }
  catch { return false; }
}

function shiftValid(value, partial = false) {
  if (!(object(value) &&
    (partial && value.start == null || time(value.start)) &&
    (partial && value.end == null || time(value.end)) &&
    (partial && value.break == null || integer(value.break,0,720)) &&
    (partial && value.days == null || list(value.days, day => integer(day,0,6))))) return false;
  if (value.start == null || value.end == null || value.break == null) return partial;
  const minutes = text => Number(text.slice(0,2)) * 60 + Number(text.slice(3,5));
  return (minutes(value.end) - minutes(value.start) + 1440) % 1440 > value.break;
}

function policyValid(p) {
  return object(p) && shiftValid(p.shift) && list(p.holidays,validDate) && typeof p.infer === 'boolean' &&
    (p.groMarket == null || typeof p.groMarket === 'boolean') &&
    integer(p.divisor,1,366) && integer(p.standard,1,1440) &&
    integer(p.ot,100,1000) && integer(p.double,p.ot,1000) &&
    integer(p.arrival,0,240) && integer(p.early,0,480) && integer(p.extension,0,480) && integer(p.max,1,1440) &&
    (p.repeatStart == null || integer(p.repeatStart,0,10)) &&
    choice(p.rest,['standard','ot','double']) && choice(p.holiday,['standard','ot','double']) &&
    choice(p.otBasis,['basic','fixed']) && choice(p.epfBasis,['basic','fixed','gross']) && choice(p.etfBasis,['basic','fixed','gross']) &&
    [p.epfEmployee,p.epfEmployer,p.etfEmployer].every(value => integer(value,0,10000));
}

function employeeValid(person) {
  return object(person) && integer(person.basic,1,1e9) && integer(person.allowance,0,1e9) &&
    (person.epfAllowance == null || integer(person.epfAllowance,0,person.allowance)) && shiftValid(person.shift,true);
}

function punchValid(punch, month) {
  return object(punch) && string(punch.name) && !!punch.name.trim() && string(punch.id) && !!punch.id.trim() &&
    validDate(punch.date) && punch.date.startsWith(month + '-') && time(punch.time,true) && choice(punch.direction,['','IN','OUT']) &&
    (punch.exactRepeats == null || integer(punch.exactRepeats,1)) &&
    (punch.source == null || punch.source === 'Manual entry' && manualRecordValid(punch));
}

function manualRecordValid(record) {
  return object(record) && choice(record.direction,['IN','OUT']) && time(record.time,true) &&
    string(record.reason,500) && string(record.recordedAt,40) && !Number.isNaN(Date.parse(record.recordedAt)) &&
    (record.voidReason == null && record.voidedAt == null ||
      string(record.voidReason,500) && !!record.voidReason.trim() && string(record.voidedAt,40) && !Number.isNaN(Date.parse(record.voidedAt)));
}

function issueValid(issue) {
  return object(issue) && integer(issue.record,2) && ['name','id','date','time','reason'].every(key => string(issue[key]));
}

function intervalValid(interval) {
  return object(interval) && integer(interval.start,0,86399) && integer(interval.break,0,720) &&
    integer(interval.end,interval.start + interval.break * 60 + 1,interval.start + 86400) &&
    string(interval.source,70) && (interval.reason == null || string(interval.reason,500));
}

function reviewValid(review) {
  return object(review) && string(review.reason,500) && !!review.reason.trim() &&
    (review.skip === true || intervalValid(review));
}

const countsValid = counts => object(counts) && ['regular','ot','double'].every(key => integer(counts[key]));

function snapshotValid(snapshot, month, ids) {
  if (snapshot == null) return true;
  const result = snapshot.result;
  return object(snapshot) && string(snapshot.approvedAt,40) && !Number.isNaN(Date.parse(snapshot.approvedAt)) &&
    (snapshot.policy == null || policyValid(snapshot.policy)) && brandingValid(snapshot.payslipBranding) && object(result) &&
    list(result.issues,issueValid) && integer(result.unresolved) && integer(result.missing) && typeof result.ready === 'boolean' &&
    list(result.people, person => object(person) && ids.has(person.id) && string(person.name) && list(person.names,stringValue => string(stringValue)) &&
      typeof person.identityPending === 'boolean' && shiftValid(person.shift) &&
      (person.adjustments == null || list(person.adjustments,adjustmentValid)) &&
      (person.paymentException == null || string(person.paymentException,200)) &&
      (person.person == null || employeeValid(person.person)) && countsValid(person.counts) &&
      (person.pay == null || dictionary(person.pay, amount => amount == null || integer(amount,-MAX_AMOUNT))) &&
      list(person.days, day => object(day) && validDate(day.date) && day.date.startsWith(month + '-') &&
        list(day.punches,punch => punchValid(punch,month) && punch.id === person.id && punch.date === day.date) &&
        (day.ignoredRepeats == null || list(day.ignoredRepeats,punch => punchValid(punch,month) && punch.id === person.id && punch.date === day.date)) &&
        (day.review == null || reviewValid(day.review)) && (day.interval == null || intervalValid(day.interval)) &&
        (day.leave == null || leaveValid(day.leave)) &&
        string(day.exception) && countsValid(day.counts))) &&
    new Set(result.people.map(person => person.id)).size === result.people.length && result.people.length === ids.size;
}

function draftValid(draft, month) {
  if (!object(draft) || !monthKey(month)) return false;
  const batch = draft.batch;
  if (!object(batch) || !list(batch.punches,punch => punchValid(punch,month)) || !list(batch.issues,issueValid) ||
      !integer(batch.excluded) || !integer(batch.duplicates) ||
      (batch.names != null && !dictionary(batch.names,names => list(names,name => string(name))))) return false;
  const ids = new Set(batch.punches.map(punch => punch.id));
  const belongs = date => validDate(date) && date.startsWith(month + '-');
  if (draft.manualPunches != null && !dictionary(draft.manualPunches,item =>
    object(item) && string(item.name) && !!item.name.trim() &&
    dictionary(item.dates,(records,date) => belongs(date) && list(records,manualRecordValid)))) return false;
  if (draft.reviewNames != null && !dictionary(draft.reviewNames,name => string(name))) return false;
  if (draft.reviewRecheck != null && !dictionary(draft.reviewRecheck,dates => list(dates,belongs))) return false;
  if (draft.leave != null && !dictionary(draft.leave,days => dictionary(days,(entry,date) => belongs(date) && leaveValid(entry)))) return false;
  if (draft.adjustments != null && !dictionary(draft.adjustments,entries => list(entries,adjustmentValid))) return false;
  for (const [id,item] of Object.entries(draft.manualPunches || {})) {
    if (Object.values(item.dates).some(records => records.some(punch => !punch.voidReason))) ids.add(id);
  }
  for (const id of Object.keys(draft.reviewNames || {})) {
    if (Object.hasOwn(draft.reviews || {},id) && Object.keys(draft.reviews[id]).length) ids.add(id);
  }
  return policyValid(draft.policy) && typeof draft.rulesConfirmed === 'boolean' && dictionary(draft.roster,employeeValid) &&
    dictionary(draft.reviews,days => dictionary(days,(review,date) => validDate(date) && date.startsWith(month + '-') && reviewValid(review))) &&
    dictionary(draft.identity,item => object(item) && string(item.name) && string(item.reason,500)) &&
    dictionary(draft.exclusions,reason => string(reason,500)) && snapshotValid(draft.snapshot,month,ids);
}

export function createBackup(workspace, key, now = new Date()) {
  const { policy, roster, months, selected, branding } = workspace;
  return { format: BACKUP_FORMAT, version: 1, workspace: key, savedAt: now.toISOString(),
    data: { policy, roster, months, selected, branding: branding || null } };
}

export function readBackup(text, key) {
  if (!string(text,MAX_BACKUP_BYTES)) throw Error('Choose a backup under 20 MB.');
  let backup;
  try {
    backup = JSON.parse(text, (name, value) => {
      if (name === '__proto__' || name === 'prototype' || name === 'constructor') throw Error();
      return value;
    });
  } catch { throw Error('This file is not valid PixelCraft Payroll backup JSON.'); }
  if (backup?.format !== BACKUP_FORMAT || backup.version !== 1) throw Error('This backup format or version is unsupported.');
  if (!['live','demo'].includes(key) || backup.workspace !== key) throw Error('Open the matching workspace before restoring this backup.');
  const data = backup.data;
  if (!string(backup.savedAt,40) || Number.isNaN(Date.parse(backup.savedAt)) || !object(data) ||
    !policyValid(data.policy) || !dictionary(data.roster,employeeValid) || !dictionary(data.months,draftValid) ||
    !brandingValid(data.branding) || (data.selected !== '' && (!monthKey(data.selected) || !Object.hasOwn(data.months,data.selected)))) {
    throw Error('The backup contains invalid payroll data. The workspace has not been changed.');
  }
  return backup;
}

export function planBackupRestore(workspace, backup) {
  const incoming = backup.data;
  const months = { ...workspace.months };
  const roster = { ...workspace.roster };
  const entries = Object.entries(incoming.months).sort(([left],[right]) => left.localeCompare(right)).map(([month, draft]) => {
    const previous = months[month];
    const status = !previous ? 'add' : same(previous,draft) ? 'unchanged' : previous.snapshot ? 'locked' : 'conflict';
    if (status === 'add') months[month] = draft;
    return { month, status, approved: !!draft.snapshot };
  });
  let employeesAdded = 0, employeeConflicts = 0;
  for (const [id, person] of Object.entries(incoming.roster)) {
    if (!Object.hasOwn(roster,id)) { roster[id] = person; employeesAdded++; }
    else if (!same(roster[id],person)) employeeConflicts++;
  }
  const pristine = workspace.revision === 0 && !Object.keys(workspace.months).length && !Object.keys(workspace.roster).length;
  return { entries, employeesAdded, employeeConflicts, restoresSettings: pristine,
    workspace: { ...workspace, months, roster,
      selected: workspace.selected || incoming.selected || Object.keys(months).sort()[0] || '',
      ...(pristine ? { policy: incoming.policy, branding: incoming.branding || null } : {}) } };
}

const ZIP_CRC = Uint32Array.from({ length:256 },(_,value) => {
  let crc = value;
  for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  return crc;
});

export function statementZip(entries) {
  const encoder = new TextEncoder(), local = [], central = [];
  let offset = 0, directorySize = 0;
  const used = new Set();
  if (!entries.length || entries.length > 65535) throw Error('Select a supported number of statements.');
  for (const { name,text } of entries) {
    if (!/^[a-zA-Z0-9-]+\.html$/.test(name) || used.has(name)) throw Error('A statement filename is invalid or repeated.');
    used.add(name);
    const filename = encoder.encode(name), bytes = encoder.encode(text);
    const crc = bytes.reduce((value,byte) => (value >>> 8) ^ ZIP_CRC[(value ^ byte) & 255],-1) ^ -1;
    const file = new Uint8Array(30 + filename.length), info = new DataView(file.buffer);
    info.setUint32(0,0x04034b50,true);
    info.setUint16(4,20,true);
    info.setUint16(12,33,true);
    info.setUint32(14,crc,true);
    info.setUint32(18,bytes.length,true);
    info.setUint32(22,bytes.length,true);
    info.setUint16(26,filename.length,true);
    file.set(filename,30);
    local.push(file,bytes);
    const entry = new Uint8Array(46 + filename.length), index = new DataView(entry.buffer);
    index.setUint32(0,0x02014b50,true);
    index.setUint16(4,20,true);
    entry.set(file.subarray(4,30),6);
    index.setUint32(42,offset,true);
    entry.set(filename,46);
    central.push(entry);
    offset += file.length + bytes.length;
    directorySize += entry.length;
    if (offset + directorySize > 100_000_000) throw Error('Select fewer statements per download.');
  }
  const end = new Uint8Array(22), directory = new DataView(end.buffer);
  directory.setUint32(0,0x06054b50,true);
  directory.setUint16(8,entries.length,true);
  directory.setUint16(10,entries.length,true);
  directory.setUint32(12,directorySize,true);
  directory.setUint32(16,offset,true);
  return new Blob([...local,...central,end],{ type:'application/zip' });
}
