import { DatabaseSync, backup } from 'node:sqlite';
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdir, rename } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { initialWorkspace } from './demo.mjs';
import { approve, validDate, payrollRegister, parseAttendance, planAttendanceImport, applyAttendanceImport } from './payroll.mjs';
import { createBackup, readBackup, MAX_BACKUP_BYTES } from './storage.mjs';
import { DAY_MS, PLAN, planByKey, planByName, rankPlan } from './trial.mjs';

const roles = ['platform-admin','owner','admin','payroll','employee'];
const companyEditors = ['owner','admin','payroll'];
const companyApprovers = ['owner','admin'];
const plans = ['Starter','Growth','Business'];
const management = ['trial','renewal','manual'];
const TTL = 8 * 60 * 60 * 1000;
const digest = value => createHash('sha256').update(value).digest('hex');
const ordinaryEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const clockFormat = new Intl.DateTimeFormat('en',{ timeZone:'Asia/Colombo', year:'numeric',month:'2-digit',day:'2-digit' });
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const byText = (value,limit) => typeof value === 'string' && value.trim().length > 0 && value.length <= limit;
const isMonth = month => typeof month === 'string' && month.length === 7 && validDate(month + '-01');
const fail = (status,message) => { throw Object.assign(Error(message),{status}); };

function today(date) {
  const parts = Object.fromEntries(clockFormat.formatToParts(date).map(({type,value}) => [type,value]));
  return parts.year + '-' + parts.month + '-' + parts.day;
}

function passwordHash(password,salt) {
  return scryptSync(password,salt,32);
}

function publicUser(user) {
  return { id:user.id, role:user.role, email:user.email, tenantId:user.tenant_id, employeeId:user.employee_id };
}

function json(res,status,data) {
  res.writeHead(status,{ 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store' });
  res.end(JSON.stringify(data));
}
const cookieValue = (req,name) => String(req.headers.cookie || '').split(';').find(part => part.trimStart().startsWith(name + '='))?.trim().slice(name.length + 1);
const token = () => randomBytes(32).toString('base64url');
const validToken = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
function cookie(res,origin,name,value,seconds,lax = false) {
  res.appendHeader('Set-Cookie',name + '=' + value + '; Path=/; HttpOnly; SameSite=' + (lax ? 'Lax' : 'Strict') +
    '; Max-Age=' + seconds + (origin.startsWith('https://') ? '; Secure' : ''));
}
function redirect(res,location) {
  res.writeHead(303,{ Location:location, 'Cache-Control':'no-store', 'Referrer-Policy':'no-referrer' }).end();
}

async function body(req,maxBytes = 65536) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') fail(415,'Use JSON data.');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) fail(413,'The request is too large.');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {}
  fail(400,'Send a valid JSON object.');
}

function staffUsage(state, employeeAccounts, includeApproved = false) {
  const ids = new Set([...Object.keys(state.roster),...employeeAccounts]);
  for (const draft of Object.values(state.months)) {
    if (!includeApproved && draft.snapshot) continue;
    for (const punch of draft.batch.punches) ids.add(punch.id);
    for (const [id,value] of Object.entries(draft.manualPunches || {})) {
      if (Object.values(value.dates).some(records => records.some(record => !record.voidReason))) ids.add(id);
    }
  }
  return ids.size;
}

function employeeStatement(workspace,employeeId,month) {
  const draft = workspace.months[month];
  const person = draft?.snapshot?.result.people.find(person => person.id === employeeId);
  if (!person) return null;
  const amount = key => Number.isSafeInteger(person.pay?.[key]) ? person.pay[key] : null;
  const pay = Object.fromEntries(['basic','allowance','overtime','doubleOvertime','gross','employeeEPF',
    'net','additionalEarnings','advances','otherDeductions','leaveDeduction'].map(key => [key,amount(key)]));
  const counts = Object.fromEntries(['regular','ot','double'].map(key => [key,person.counts?.[key] ?? null]));
  return { month, status:'Approved', id:person.id, name:person.name, pay, counts,
    brandingName:draft.snapshot.payslipBranding?.name || null };
}

export function openShared(databasePath, { now = () => new Date(), google = null, pilotEmails = null } = {}) {
  const pilot = pilotEmails !== null;
  if (pilot && (!google || !(pilotEmails instanceof Set) || !pilotEmails.size)) throw Error('Pilot requires Google and an explicit tester allowlist.');
  const [SESS,FLOW,SIGNUP] = pilot ? ['__Host-pixelcraft_session','__Host-pixelcraft_google','__Host-pixelcraft_signup'] :
    ['suneth_trial_session','suneth_google_flow','suneth_signup_proof'];
  const db = new DatabaseSync(databasePath);
  db.exec('PRAGMA busy_timeout=5000');
  if (pilot) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
      const tagged = tables.some(row => row.name === 'payroll_pilot_metadata');
      if (tables.length && (!tagged || db.prepare('SELECT version FROM payroll_pilot_metadata').get()?.version !== 1)) {
        throw Error('Pilot requires a new database or a verified backup of this pilot.');
      }
      if (!tagged) db.exec('CREATE TABLE payroll_pilot_metadata (version INTEGER PRIMARY KEY CHECK(version=1)); INSERT INTO payroll_pilot_metadata VALUES (1);');
      db.exec('COMMIT');
    } catch (error) { db.close(); throw error; }
  }
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS tenants (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, plan TEXT NOT NULL, effective_on TEXT NOT NULL,
      staff_limit INTEGER NOT NULL CHECK(staff_limit>0), staff_usage INTEGER NOT NULL DEFAULT 0,
      access TEXT NOT NULL DEFAULT 'active', management TEXT NOT NULL, renewal_on TEXT,
      pending_plan TEXT, pending_limit INTEGER, pending_on TEXT, revision INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, tenant_id TEXT REFERENCES tenants(id), employee_id TEXT, role TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE, salt TEXT NOT NULL, hash TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS employee_portal_account ON accounts(tenant_id,employee_id) WHERE role='employee';
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, expiry INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workspaces (tenant_id TEXT PRIMARY KEY REFERENCES tenants(id), payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS subscriptions (
      tenant_id TEXT PRIMARY KEY REFERENCES tenants(id), started_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
      activated_at INTEGER, requested_plan TEXT, requested_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS google_accounts (
      issuer TEXT NOT NULL, subject TEXT NOT NULL, account_id TEXT NOT NULL UNIQUE REFERENCES accounts(id),
      PRIMARY KEY(issuer,subject)
    );
    CREATE TABLE IF NOT EXISTS oauth_pending (
      token TEXT PRIMARY KEY, kind TEXT NOT NULL, browser TEXT, payload TEXT NOT NULL, expiry INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS audit (
      id INTEGER PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), actor_id TEXT NOT NULL,
      area TEXT NOT NULL, event TEXT NOT NULL, details TEXT NOT NULL, occurred_at TEXT NOT NULL
    );`);
  const tenantByID = id => db.prepare('SELECT * FROM tenants WHERE id=?').get(id);
  const allowedEmail = email => !pilot || pilotEmails.has(email.toLowerCase());
  const pilotAccount = user => allowedEmail(user.email) && (!pilot || user.role === 'owner' &&
    db.prepare('SELECT 1 FROM google_accounts WHERE account_id=?').get(user.id));
  function entitlement(tenantId) {
    const row = tenantId && db.prepare('SELECT * FROM subscriptions WHERE tenant_id=?').get(tenantId);
    if (!row) return { managed:false,readOnly:false,advanced:true,members:true };
    const company = tenantByID(tenantId);
    const plan = planByName(company.plan);
    const status = row.activated_at != null ? 'active' : now().getTime() < row.expires_at ? 'trial' : 'expired';
    return { managed:true, ...plan, status, readOnly:status === 'expired', startedAt:new Date(row.started_at).toISOString(),
      expiresAt:new Date(row.expires_at).toISOString(), requestedPlan:row.requested_plan, staffUsage:company.staff_usage };
  }
  const accountResponse = user => ({ ...publicUser(user), entitlement:entitlement(user.tenant_id), ...(pilot ? { pilot:true } : {}) });
  function requireWrite(access) {
    if (access.readOnly) fail(403,'This trial expired. Existing payroll is read-only.');
  }
  function requireFeature(access,feature) {
    if (!access[feature]) fail(403,feature === 'members' ? 'Team accounts and self-service require Business.' :
      'Manual attendance, leave, adjustments and advanced reports require Growth or Business.');
  }
  const audit = (tenantId, actorId, area, event, detail) => db.prepare(
    'INSERT INTO audit(tenant_id,actor_id,area,event,details,occurred_at) VALUES(?,?,?,?,?,?)')
    .run(tenantId,actorId,area,event,JSON.stringify(detail),now().toISOString());
  const read = tenantId => JSON.parse(db.prepare('SELECT payload FROM workspaces WHERE tenant_id=?').get(tenantId).payload);
  const employeeAccounts = tenantId => db.prepare("SELECT employee_id FROM accounts WHERE tenant_id=? AND role='employee'")
    .all(tenantId).map(row => row.employee_id);
  const tx = callback => {
    db.exec('BEGIN IMMEDIATE');
    try { const result = callback(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };

  function applyScheduled() {
    const current = today(now());
    for (const item of db.prepare('SELECT * FROM tenants WHERE pending_on<=?').all(current)) {
      tx(() => {
        const changed = db.prepare('UPDATE tenants SET plan=pending_plan,effective_on=pending_on,staff_limit=pending_limit,pending_plan=NULL,pending_on=NULL,pending_limit=NULL,revision=revision+1 WHERE id=? AND pending_on=?')
          .run(item.id,item.pending_on);
        if (changed.changes) audit(item.id,'system','platform','Plan took effect',{ plan:item.pending_plan, limit:item.pending_limit,effectiveOn:item.pending_on });
      });
    }
  }

  function config(input) {
    if (!byText(input.name,120) || !plans.includes(input.plan) || !management.includes(input.management) ||
      !Number.isSafeInteger(input.staffLimit) || input.staffLimit < 1 || input.staffLimit > 100000 ||
      !validDate(input.effectiveOn) || (input.renewalOn && !validDate(input.renewalOn))) fail(400,'Enter a valid company, plan, staff limit and dates.');
    return { name:input.name.trim(), plan:input.plan, staffLimit:input.staffLimit,effectiveOn:input.effectiveOn,
      management:input.management, renewalOn:input.renewalOn || null };
  }

  function insertTenant(input,actorId) {
    const next = config(input);
    if (next.effectiveOn > today(now())) fail(400,'Set an initial plan effective today or earlier.');
    const id = randomUUID();
    db.prepare('INSERT INTO tenants(id,name,plan,effective_on,staff_limit,management,renewal_on) VALUES(?,?,?,?,?,?,?)')
        .run(id,next.name,next.plan,next.effectiveOn,next.staffLimit,next.management,next.renewalOn);
      db.prepare('INSERT INTO workspaces VALUES (?,?)').run(id,JSON.stringify(initialWorkspace('live')));
      audit(id,actorId,'platform','Company created',next);
    return tenantByID(id);
  }
  const createTenant = (input,actorId) => tx(() => insertTenant(input,actorId));

  function updateTenant(id,input,actorId) {
    const next = config(input);
    if (input.confirm !== true || !byText(input.reason,300) || !['active','suspended'].includes(input.access)) {
      fail(400,'Confirm the change and enter a reason.');
    }
    return tx(() => {
      const old = tenantByID(id);
      if (!old) fail(404,'Company not found.');
      if (old.revision !== input.revision) fail(409,'The company changed. Refresh before saving.');
      const schedule = next.effectiveOn > today(now());
      if (entitlement(id).managed && (next.plan !== old.plan || next.staffLimit !== old.staff_limit || next.effectiveOn !== old.effective_on)) {
        fail(409,'Use the separate activation action to change a signup company’s plan.');
      }
      if (next.staffLimit !== old.staff_limit && next.staffLimit < old.staff_usage) fail(409,'The proposed staff limit is below current usage.');
      db.prepare(`UPDATE tenants SET name=?,plan=?,effective_on=?,staff_limit=?,access=?,management=?,renewal_on=?,
        pending_plan=?,pending_limit=?,pending_on=?,revision=revision+1 WHERE id=?`).run(next.name,
        schedule ? old.plan : next.plan,schedule ? old.effective_on : next.effectiveOn,schedule ? old.staff_limit : next.staffLimit,
        input.access,next.management,next.renewalOn,schedule ? next.plan : null,schedule ? next.staffLimit : null,schedule ? next.effectiveOn : null,id);
      if (input.access === 'suspended') {
        db.prepare('DELETE FROM sessions WHERE account_id IN (SELECT id FROM accounts WHERE tenant_id=?)').run(id);
      }
      audit(id,actorId,'platform',schedule ? 'Plan scheduled and account updated' : 'Account updated',
        { from:{ plan:old.plan,access:old.access,limit:old.staff_limit,management:old.management,renewalOn:old.renewal_on },
          to:{ ...next,access:input.access },reason:input.reason.trim() });
      return tenantByID(id);
    });
  }

  function addAccount({ email,password,role,tenantId = null,employeeId = null },actorId = 'local setup') {
    email = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!ordinaryEmail.test(email) || email.length > 200 || !byText(password,256) || password.length < 12 ||
      !roles.includes(role) || (role === 'platform-admin' ? tenantId !== null : !tenantByID(tenantId)) ||
      (role === 'employee' ? !byText(employeeId,1000) : employeeId !== null)) fail(400,'Account, role or password is invalid.');
    const id = randomUUID(), salt = randomBytes(16).toString('hex'), hash = passwordHash(password,salt).toString('hex');
    tx(() => {
      const access = entitlement(tenantId);
      if (tenantId) {
        requireWrite(access);
        if (access.managed && role !== 'owner') requireFeature(access,'members');
        if (access.managed && role === 'owner') fail(403,'Signup companies already have an owner.');
      }
      if (role === 'employee') {
        const company = tenantByID(tenantId);
        const usage = staffUsage(read(tenantId),[...employeeAccounts(tenantId),employeeId],access.managed);
        if (usage > company.staff_limit && usage > company.staff_usage) fail(409,'Employee staff limit reached.');
        db.prepare('UPDATE tenants SET staff_usage=? WHERE id=?').run(usage,tenantId);
      }
      db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?,?)').run(id,tenantId,employeeId,role,email,salt,hash);
      if (tenantId) audit(tenantId,actorId,'access','Account added',{ role });
    });
    return id;
  }

  const emptyBatch = batch => batch?.punches?.length === 0 && batch.issues?.length === 0 && batch.excluded === 0 && batch.duplicates === 0;
  function validateManagedChanges(previous,next,access) {
    for (const [month,draft] of Object.entries(next.months)) {
      const prior = previous.months[month];
      if (prior ? !same(prior.batch,draft.batch) : !access.advanced || !emptyBatch(draft.batch) ||
        !Object.keys(draft.manualPunches || {}).length || draft.snapshot) {
        fail(403,'Use attendance import to create or change device attendance.');
      }
      if (access.advanced) continue;
      for (const key of ['manualPunches','leave','adjustments','reviewNames']) {
        if (!same(prior?.[key] || {},draft[key] || {})) requireFeature(access,'advanced');
      }
      const deviceDates = new Set(draft.batch.punches.map(punch => JSON.stringify([punch.id,punch.date])));
      for (const [id,reviews] of Object.entries(draft.reviews)) {
        for (const [date,review] of Object.entries(reviews)) {
          if (!same(prior?.reviews?.[id]?.[date],review) && !deviceDates.has(JSON.stringify([id,date]))) requireFeature(access,'advanced');
        }
      }
    }
    for (const month of Object.keys(previous.months)) {
      if (!Object.hasOwn(next.months,month)) fail(403,'Existing payroll months cannot be removed.');
    }
  }

  function persistWorkspace(user,next,previous,revision,approvals = []) {
    const tenantId = user.tenant_id, company = tenantByID(tenantId);
    if (company.access !== 'active') fail(403,'Company access is suspended.');
    const access = entitlement(tenantId);
    requireWrite(access);
    const usage = staffUsage(next,employeeAccounts(tenantId),access.managed);
    if (usage > company.staff_limit && (access.managed || usage > company.staff_usage)) fail(409,'Employee staff limit reached.');
    const saved = { ...next,revision };
    const dates = new Set([...Object.keys(previous.months),...Object.keys(saved.months)]);
    const changedMonths = [...dates].filter(month => !same(previous.months[month],saved.months[month])).sort();
    db.prepare('UPDATE workspaces SET payload=? WHERE tenant_id=?').run(JSON.stringify(saved),tenantId);
    db.prepare('UPDATE tenants SET staff_usage=? WHERE id=?').run(usage,tenantId);
    audit(tenantId,user.id,'payroll',approvals.length ? 'Payroll approved' : 'Workspace saved',
      { revision:saved.revision, approvals, changedMonths, staffUsage:usage });
    return saved;
  }

  function putWorkspace(user,input) {
    const tenantId = user.tenant_id;
    if (!Number.isSafeInteger(input.revision) || input.revision < 1) fail(400,'Workspace revision is required.');
    const envelope = JSON.stringify(createBackup(input,'live',now()));
    let next;
    try { next = readBackup(envelope,'live').data; }
    catch { fail(400,'The workspace contains invalid payroll data.'); }
    return tx(() => {
      const previous = read(tenantId);
      const access = entitlement(tenantId);
      requireWrite(access);
      if (input.revision !== previous.revision + 1) fail(409,'This workspace changed. Reload and try again.');
      if (access.managed) validateManagedChanges(previous,next,access);
      for (const [month,draft] of Object.entries(previous.months)) {
        if (draft.snapshot && !same(draft,next.months[month])) fail(409,'Approved payroll is locked.');
      }
      const approvals = [];
      for (const [month,draft] of Object.entries(next.months)) {
        if (!draft.snapshot || previous.months[month]?.snapshot) continue;
        if (!companyApprovers.includes(user.role)) fail(403,'Only a company owner or admin can approve payroll.');
        const before = previous.months[month];
        if (!before || !same(before,{ ...draft,snapshot:null })) fail(409,'Save the reviewed draft before approval.');
        let locked;
        try { locked = approve(before,before.roster,now().toISOString()); }
        catch (error) { fail(409,error.message); }
        locked.snapshot.payslipBranding = next.branding || null;
        next.months[month] = locked;
        approvals.push(month);
      }
      return persistWorkspace(user,next,previous,input.revision,approvals);
    });
  }

  function importWorkspace(user,input) {
    const text = input.csv;
    if (!byText(text,MAX_BACKUP_BYTES) || (input.month !== '' && !isMonth(input.month)) ||
      input.basic != null && (!Number.isSafeInteger(input.basic) || input.basic < 1 || input.basic > 1e9)) fail(400,'Choose a valid attendance import.');
    requireWrite(entitlement(user.tenant_id));
    let parsed;
    try { parsed = parseAttendance(text); } catch (error) { fail(400,error.message); }
    return tx(() => {
      const previous = read(user.tenant_id);
      if (previous.revision !== input.revision) fail(409,'This workspace changed. Reload and try again.');
      let change;
      try { change = applyAttendanceImport(previous,planAttendanceImport(parsed,previous,input.month),input.basic,input.replace === true); }
      catch (error) { fail(400,error.message); }
      return { workspace:persistWorkspace(user,change.workspace,previous,previous.revision + 1), counts:change.counts };
    });
  }

  const attempts = new Map();
  const fakeSalt = randomBytes(16).toString('hex'), fakeHash = randomBytes(32);
  function issueSession(res,origin,account) {
    if (!pilotAccount(account)) fail(403,'This Google account is outside the pilot.');
    const current = now().getTime();
    if (account.tenant_id && tenantByID(account.tenant_id).access !== 'active') fail(403,'Company access is suspended.');
    const access = entitlement(account.tenant_id);
    if (access.managed && account.role !== 'owner') requireFeature(access,'members');
    db.prepare('DELETE FROM sessions WHERE expiry<=?').run(current);
    const value = token();
    db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(value),account.id,current + TTL);
    if (account.tenant_id) audit(account.tenant_id,account.id,'access','Signed in',{ role:account.role });
    cookie(res,origin,SESS,value,TTL / 1000);
    return accountResponse(account);
  }
  function login(req,res,input,origin) {
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase().slice(0,200) : '';
    const password = typeof input.password === 'string' && input.password.length <= 256 ? input.password : '';
    const current = now().getTime(), remote = req.socket.remoteAddress;
    const recent = (attempts.get(remote) || []).filter(time => current - time < 60000);
    if (recent.length >= 12) fail(429,'Too many attempts. Try again in a minute.');
    attempts.set(remote,[...recent,current]);
    const account = db.prepare('SELECT * FROM accounts WHERE email=?').get(email);
    const hash = passwordHash(password,account?.salt || fakeSalt);
    if (!timingSafeEqual(hash,account ? Buffer.from(account.hash,'hex') : fakeHash) || !account ||
      db.prepare('SELECT 1 FROM google_accounts WHERE account_id=?').get(account.id) ||
      account.tenant_id && tenantByID(account.tenant_id).access !== 'active') fail(401,'Sign-in failed.');
    return issueSession(res,origin,account);
  }

  function currentUser(req) {
    const token = cookieValue(req,SESS);
    if (!validToken(token)) fail(401,'Sign in to continue.');
    const user = db.prepare('SELECT accounts.* FROM sessions JOIN accounts ON accounts.id=sessions.account_id WHERE sessions.token=? AND sessions.expiry>?')
      .get(digest(token),now().getTime());
    if (!user) fail(401,'Sign in to continue.');
    if (!pilotAccount(user)) fail(401,'Sign in with an invited Google account.');
    if (user.tenant_id && tenantByID(user.tenant_id).access !== 'active') fail(403,'Company access is suspended.');
    const access = entitlement(user.tenant_id);
    if (access.managed && user.role !== 'owner') requireFeature(access,'members');
    return { user,token };
  }

  const oauthTTL = 10 * 60 * 1000;
  function reserve(kind,key,value,browser = null) {
    return tx(() => {
      const time = now().getTime();
      db.prepare('DELETE FROM oauth_pending WHERE expiry<=?').run(time);
      if (db.prepare('SELECT count(*) AS total FROM oauth_pending WHERE kind=?').get(kind).total >= 1000) {
        fail(429,'Try signing in again in a few minutes.');
      }
      db.prepare('INSERT INTO oauth_pending VALUES (?,?,?,?,?)').run(digest(key),kind,browser,JSON.stringify(value),time + oauthTTL);
    });
  }
  const oauthAvailable = origin => !!google && (!google.origin || google.origin === origin);
  const findGoogle = identity => db.prepare('SELECT accounts.* FROM google_accounts JOIN accounts ON accounts.id=google_accounts.account_id WHERE issuer=? AND subject=?')
    .get(identity.issuer,identity.subject);
  function startGoogle(res,url,origin) {
    if (!oauthAvailable(origin)) fail(503,'Google sign-in is not configured on this port.');
    const requested = url.searchParams.getAll('plan');
    const returning = url.searchParams.get('return') === '1' && requested.length === 0;
    const plan = requested.length === 1 ? planByKey(requested[0]) : null;
    if (!plan && !returning) fail(400,'Choose starter, growth or business before signing up.');
    const browser = token(), state = token(), nonce = token(), verifier = token();
    reserve('google',state,{ nonce,verifier,plan:plan?.key },digest(browser));
    cookie(res,origin,FLOW,browser,oauthTTL / 1000,true);
    redirect(res,google.authorize({ state,nonce,verifier }));
  }

  async function completeGoogle(req,res,url,origin) {
    const state = url.searchParams.get('state'), browser = cookieValue(req,FLOW), code = url.searchParams.get('code');
    if (!oauthAvailable(origin) || url.searchParams.getAll('state').length !== 1 || !validToken(state) || !validToken(browser)) {
      return redirect(res,'/signup?error=restart');
    }
    const pending = db.prepare("DELETE FROM oauth_pending WHERE token=? AND kind='google' AND browser=? AND expiry>? RETURNING payload")
      .get(digest(state),digest(browser),now().getTime());
    if (!pending) return redirect(res,'/signup?error=restart');
    const flow = JSON.parse(pending.payload);
    cookie(res,origin,FLOW,'',0,true);
    if (url.searchParams.has('error') || url.searchParams.getAll('code').length !== 1 || !byText(code,2048)) return redirect(res,'/signup?error=restart');
    try {
      const identity = await google.exchange({ code,nonce:flow.nonce,verifier:flow.verifier,now:now().getTime() });
      if (identity?.issuer !== 'https://accounts.google.com' || !byText(identity.subject,255) ||
        !byText(identity.email,200) || !ordinaryEmail.test(identity.email)) throw Error();
      identity.email = identity.email.toLowerCase();
      if (!allowedEmail(identity.email)) return redirect(res,'/signup?error=invite');
      const account = findGoogle(identity);
      if (account) {
        issueSession(res,origin,account);
        return redirect(res,'/shared/payroll');
      }
      if (db.prepare('SELECT 1 FROM accounts WHERE email=?').get(identity.email)) return redirect(res,'/signup?error=existing');
      if (!flow.plan) return redirect(res,'/signup?error=choose');
      const proof = token();
      reserve('signup',proof,{ identity,plan:flow.plan });
      cookie(res,origin,SIGNUP,proof,oauthTTL / 1000,true);
      return redirect(res,'/signup/company');
    } catch { return redirect(res,'/signup?error=restart'); }
  }
  function pendingSignup(req) {
    const proof = cookieValue(req,SIGNUP);
    const pending = validToken(proof) && db.prepare("SELECT payload FROM oauth_pending WHERE token=? AND kind='signup' AND expiry>?")
      .get(digest(proof),now().getTime());
    if (!pending) fail(401,'Verify your Google account to continue.');
    const entry = JSON.parse(pending.payload);
    if (!allowedEmail(entry.identity.email)) fail(403,'This Google account is outside the pilot.');
    return entry;
  }
  function finishSignup(req,res,input,origin) {
    const entry = pendingSignup(req), specification = planByKey(entry.plan), identity = entry.identity;
    if (!byText(input.name,120)) fail(400,'Enter your company name.');
    const account = tx(() => {
      const previous = findGoogle(identity);
      if (previous) return previous;
      if (db.prepare('SELECT 1 FROM accounts WHERE email=?').get(identity.email)) fail(409,'That email already has a separate account.');
      const id = randomUUID(), start = now().getTime();
      const company = insertTenant({ name:input.name,plan:specification.name,staffLimit:specification.cap,
        effectiveOn:today(new Date(start)),management:'trial' },id);
      db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?,?)')
        .run(id,company.id,null,'owner',identity.email,randomBytes(16).toString('hex'),randomBytes(32).toString('hex'));
      db.prepare('INSERT INTO google_accounts VALUES (?,?,?)').run(identity.issuer,identity.subject,id);
      db.prepare('INSERT INTO subscriptions(tenant_id,started_at,expires_at) VALUES(?,?,?)').run(company.id,start,start + 7 * DAY_MS);
      audit(company.id,id,'platform','Trial started',{ plan:specification.name,end:new Date(start + 7 * DAY_MS).toISOString() });
      return db.prepare('SELECT * FROM accounts WHERE id=?').get(id);
    });
    cookie(res,origin,SIGNUP,'',0,true);
    return issueSession(res,origin,account);
  }

  function requestPlan(user,input) {
    const before = entitlement(user.tenant_id), desired = planByKey(input.plan);
    if (!before.managed || !desired || rankPlan(desired.name) < rankPlan(before.name) ||
      before.status === 'active' && desired.name === before.name) fail(400,'Choose an available plan to request.');
    if (before.requestedPlan === desired.key) return before;
    return tx(() => {
      db.prepare('UPDATE subscriptions SET requested_plan=?, requested_at=? WHERE tenant_id=?')
        .run(desired.key,now().getTime(),user.tenant_id);
      audit(user.tenant_id,user.id,'platform','Owner requested plan',{ plan:desired.name });
      return entitlement(user.tenant_id);
    });
  }
  function activatePlan(user,id,input) {
    const before = entitlement(id), desired = planByKey(input.plan);
    if (!before.managed || !desired || rankPlan(desired.name) < rankPlan(before.name) ||
      input.confirm !== true || !byText(input.reason,300)) fail(400,'Confirm the activation and enter a reason.');
    return tx(() => {
      if (tenantByID(id).revision !== input.revision) fail(409,'The company changed. Refresh before activating.');
      db.prepare('UPDATE subscriptions SET activated_at=?,requested_plan=NULL,requested_at=NULL WHERE tenant_id=?')
        .run(now().getTime(),id);
      db.prepare('UPDATE tenants SET plan=?,staff_limit=?,effective_on=?,management=?,pending_plan=NULL,pending_limit=NULL,pending_on=NULL,revision=revision+1 WHERE id=?')
        .run(desired.name,desired.cap,today(now()),'manual',id);
      audit(id,user.id,'platform','Plan activated manually',{ plan:desired.name, reason:input.reason.trim(), prior:before.name });
      return { ...tenantByID(id),subscription:entitlement(id) };
    });
  }

  const authorize = (user, allowed) => {
    if (!allowed.includes(user.role)) fail(403,'This account cannot perform that action.');
  };

  async function handle(req,res,origin) {
    try {
      if (req.headers.host !== new URL(origin).host) fail(403,'Use the configured local address.');
      if (!['GET','HEAD'].includes(req.method) && req.headers.origin !== origin) fail(403,'Request must come from this workspace.');
      applyScheduled();
      const url = new URL(req.url,origin), path = url.pathname;
      if (pilot && (path === '/api/sign-in' || path.startsWith('/api/platform/') ||
        path === '/api/company/members' || path === '/api/company/upgrade')) fail(404,'Page not found.');
      if (path === '/auth/google/start' && req.method === 'GET') return startGoogle(res,url,origin);
      if (path === '/auth/google/callback' && req.method === 'GET') return completeGoogle(req,res,url,origin);
      if (path === '/api/signup/options' && req.method === 'GET') return json(res,200,{ google:oauthAvailable(origin), pilot, plans:Object.values(PLAN) });
      if (path === '/api/signup/context' && req.method === 'GET') {
        const entry = pendingSignup(req);
        return json(res,200,{ email:entry.identity.email,plan:planByKey(entry.plan) });
      }
      if (path === '/api/signup/finish' && req.method === 'POST') return json(res,200,finishSignup(req,res,await body(req),origin));
      if (path === '/api/sign-in' && req.method === 'POST') return json(res,200,login(req,res,await body(req),origin));
      const { user,token } = currentUser(req);
      if (path === '/api/session' && req.method === 'GET') return json(res,200,accountResponse(user));
      if (path === '/api/sign-out' && req.method === 'POST') {
        db.prepare('DELETE FROM sessions WHERE token=?').run(digest(token));
        cookie(res,origin,SESS,'',0);
        return json(res,200,{ signedOut:true });
      }
      if (path === '/api/platform/tenants') {
        authorize(user,['platform-admin']);
        if (req.method === 'GET') return json(res,200,db.prepare('SELECT * FROM tenants ORDER BY name,id').all()
          .map(row => ({ ...row,subscription:entitlement(row.id) })));
        if (req.method === 'POST') {
          const form = await body(req);
          if (form.confirm !== true) fail(400,'Confirm creating this synthetic company.');
          return json(res,201,createTenant(form,user.id));
        }
      }
      const activate = /^\/api\/platform\/tenants\/([a-f0-9-]{36})\/activate$/.exec(path);
      if (activate && req.method === 'POST') {
        authorize(user,['platform-admin']);
        return json(res,200,activatePlan(user,activate[1],await body(req)));
      }
      if (path === '/api/company/upgrade' && req.method === 'POST') {
        authorize(user,['owner']);
        return json(res,200,requestPlan(user,await body(req)));
      }
      if (path === '/api/company/members') {
        authorize(user,companyApprovers);
        const access = entitlement(user.tenant_id);
        requireFeature(access,'members');
        if (req.method === 'GET') return json(res,200,db.prepare("SELECT email,role,employee_id FROM accounts WHERE tenant_id=? ORDER BY email").all(user.tenant_id));
        if (req.method === 'POST') {
          requireWrite(access);
          const input = await body(req);
          if (!['admin','payroll','employee'].includes(input.role)) fail(400,'Choose an allowed company role.');
          try { addAccount({ email:input.email,password:input.password,role:input.role,tenantId:user.tenant_id,
            employeeId:input.role === 'employee' ? input.employeeId : null },user.id); }
          catch (error) { if (error.code === 'ERR_SQLITE_ERROR' && error.errcode === 2067) fail(409,'That email or employee login already exists.'); throw error; }
          return json(res,201,{ created:true });
        }
      }
      const tenantRoute = /^\/api\/platform\/tenants\/([a-f0-9-]{36})(\/history)?$/.exec(path);
      if (tenantRoute) {
        authorize(user,['platform-admin']);
        const [,id,history] = tenantRoute;
        if (history && req.method === 'GET') return json(res,200,db.prepare(
          "SELECT event,details,occurred_at FROM audit WHERE tenant_id=? AND area='platform' ORDER BY id DESC LIMIT 200").all(id));
        if (!history && req.method === 'PUT') return json(res,200,updateTenant(id,await body(req),user.id));
      }
      if (path === '/api/workspace') {
        authorize(user,companyEditors);
        if (req.method === 'GET') return json(res,200,read(user.tenant_id));
        if (req.method === 'PUT') return json(res,200,putWorkspace(user,await body(req,MAX_BACKUP_BYTES - 200)));
      }
      if (path === '/api/workspace/import' && req.method === 'POST') {
        authorize(user,companyEditors);
        requireWrite(entitlement(user.tenant_id));
        return json(res,200,importWorkspace(user,await body(req,MAX_BACKUP_BYTES * 2)));
      }
      if (path === '/api/reports' && req.method === 'GET') {
        authorize(user,companyEditors);
        requireFeature(entitlement(user.tenant_id),'advanced');
        try { return json(res,200,payrollRegister(read(user.tenant_id),url.searchParams.get('from') || '',url.searchParams.get('to') || '')); }
        catch (error) { fail(400,error.message); }
      }
      if (path === '/api/company/history' && req.method === 'GET') {
        authorize(user,companyEditors);
        return json(res,200,db.prepare(`SELECT audit.event,audit.details,audit.occurred_at,accounts.email AS actor
          FROM audit LEFT JOIN accounts ON accounts.id=audit.actor_id AND accounts.tenant_id=audit.tenant_id
          WHERE audit.tenant_id=? AND audit.area IN ('payroll','access') ORDER BY audit.id DESC LIMIT 200`).all(user.tenant_id));
      }
      if (path === '/api/slips' && req.method === 'GET') {
        authorize(user,['employee']);
        requireFeature(entitlement(user.tenant_id),'members');
        const workspace = read(user.tenant_id), month = url.searchParams.get('month');
        if (month && !isMonth(month)) fail(400,'Choose a valid month.');
        const months = month ? [month] : Object.keys(workspace.months).sort();
        return json(res,200,months.map(period => employeeStatement(workspace,user.employee_id,period)).filter(Boolean));
      }
      fail(404,'Page not found.');
    } catch (error) {
      json(res,error.status || 500,{ error:error.status ? error.message : 'The local service could not complete this request.' });
    }
  }

  async function verifiedBackup(directory) {
    const safe = resolve(directory);
    await mkdir(safe,{ recursive:true });
    const target = join(safe,'suneth-shared-' + now().toISOString().replace(/[^0-9]/g,'') + '-' + randomUUID() + '.sqlite');
    const temporary = target + '.pending';
    await backup(db,temporary);
    const verify = new DatabaseSync(temporary);
    try {
      verify.exec('PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; DELETE FROM sessions; DELETE FROM oauth_pending; VACUUM;');
      if (verify.prepare('PRAGMA quick_check').get().quick_check !== 'ok' ||
        verify.prepare('PRAGMA foreign_key_check').all().length) throw Error('Shared backup failed integrity verification.');
      for (const { payload } of verify.prepare('SELECT payload FROM workspaces').iterate()) {
        readBackup(JSON.stringify(createBackup(JSON.parse(payload),'live',now())),'live');
      }
    } finally { verify.close(); }
    await rename(temporary,target);
    return target;
  }

  return { handle,addAccount,createTenant,verifiedBackup,close:() => db.close() };
}
