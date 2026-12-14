import { employeeAlias, employeePayFields, portalMonth } from './portal-data.mjs';
import { openStore, loadWorkspace } from './storage.mjs';
import { supabaseUrl, publishableKey } from './portal-config.mjs';

const main = document.querySelector('#portal-main');
const notice = document.querySelector('#portal-status');
const route = new URL(location.href);
const ownerMode = route.searchParams.get('owner') === '1';
const companyPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
let company = route.searchParams.get('company') || '';
let session, companyRow, employeeRow, localWorkspace, months = [], employees = [];
const safe = value => String(value ?? '').replace(/[&<>"']/g,char => ({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;',
})[char]);
const money = cents => 'LKR ' + (cents / 100).toLocaleString('en-LK',{ minimumFractionDigits:2, maximumFractionDigits:2 });
const hours = minutes => Math.floor(minutes / 60) + 'h ' + minutes % 60 + 'm';
const time = seconds => String(Math.floor(seconds / 3600) % 24).padStart(2,'0') + ':' + String(Math.floor(seconds / 60) % 60).padStart(2,'0');
const monthName = date => new Intl.DateTimeFormat('en',{ month:'long',year:'numeric',timeZone:'UTC' }).format(new Date(date + 'T00:00:00Z'));
const field = (label,name,type,attrs = '') => `<label>${label}<input name="${name}" type="${type}" ${attrs} required></label>`;

function tell(message,isError = false) {
  notice.textContent = message;
  notice.toggleAttribute('data-error',isError);
  if (message) notice.scrollIntoView({ block:'nearest' });
}

async function api(path,{ method = 'GET',body,authenticated = true } = {}) {
  if (!publishableKey) throw Error('The portal connection is still being configured.');
  const headers = { apikey:publishableKey,'Content-Type':'application/json' };
  if (authenticated && session) headers.Authorization = 'Bearer ' + session.access_token;
  const response = await fetch(supabaseUrl + path,{ method,headers,cache:'no-store',
    ...(body === undefined ? {} : { body:JSON.stringify(body) }) });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw Error(data?.error_description || data?.message || data?.error || 'The payroll service could not complete this request.');
  return data;
}
const get = (table,params) => api('/rest/v1/' + table + '?' + new URLSearchParams(params));
const rpc = (name,body) => api('/rest/v1/rpc/' + name,{ method:'POST',body });

function loginScreen(mode = 'login',jobId = '') {
  const registering = mode === 'register';
  main.innerHTML = `<section class="portal-card portal-login"><h1>${ownerMode ? 'Owner sign in' : registering ? 'Register' : 'Employee sign in'}</h1>
    ${!ownerMode && !registering && !companyPattern.test(company) ? '<p>Use the company portal link your owner shared, or register with your Register Number.</p>' : ''}
    <form data-action="${registering ? 'register' : 'login'}">
    ${ownerMode ? field('Email','email','email','autocomplete="username"') :
      registering ? field('Register Number','code','text','autocomplete="off" spellcheck="false" maxlength="40"') :
      field('Employee ID','jobId','text',`value="${safe(jobId)}" autocomplete="username"`)}
    ${field(registering ? 'Create a password' : 'Password','password','password',
      registering ? 'autocomplete="new-password" minlength="12" maxlength="72"' : 'autocomplete="current-password" maxlength="128"')}
    <button class="button primary" type="submit">${registering ? 'Activate account' : 'Sign in'}</button>
    </form>
    ${ownerMode ? '' : `<p><button class="button secondary" type="button" data-screen="${registering ? 'login' : 'register'}">${registering ? 'Back to sign in' : 'Register with a number'}</button></p>`}
    </section>`;
}

async function signIn(data) {
  if (!ownerMode && !companyPattern.test(company)) throw Error('Open your company portal link or register first.');
  const email = ownerMode ? String(data.get('email')).trim() :
    await employeeAlias(company,String(data.get('jobId')).trim().normalize('NFC'));
  session = await api('/auth/v1/token?grant_type=password',{ method:'POST',authenticated:false,body:{ email,password:data.get('password') } });
  if (ownerMode) {
    [companyRow] = await get('payroll_companies',{ select:'id,name',owner_id:'eq.' + session.user.id });
    if (!companyRow) throw Error('This account has no payroll company. Ask the project administrator to link it.');
    const db = await openStore();
    try { localWorkspace = await loadWorkspace(db,'live'); } finally { db.close(); }
    await ownerScreen();
  } else {
    [employeeRow] = await get('payroll_employees',{ select:'company_id,job_id,name',company_id:'eq.' + company,user_id:'eq.' + session.user.id });
    if (!employeeRow) throw Error('This account has no linked employee record.');
    months = await get('payroll_monthly',{ select:'month,approved,pay',company_id:'eq.' + company,job_id:'eq.' + employeeRow.job_id,order:'month.desc' });
    await employeeScreen(months[0]?.month);
  }
}

function rememberCompany(value) {
  company = value;
  route.searchParams.set('company',value);
  history.replaceState(null,'',route);
}

async function register(data) {
  const code = String(data.get('code')).replace(/[\s-]/g,'');
  const password = String(data.get('password'));
  const employee = await api('/functions/v1/register-payroll-employee',{ method:'POST',authenticated:false,body:{ code,password } });
  rememberCompany(employee.company);
  loginScreen('login',employee.jobId);
  tell(`Account activated. Sign in with Employee ID ${employee.jobId} and your password.`);
}

async function ownerScreen() {
  employees = await get('payroll_employees',{ select:'job_id,name,user_id',company_id:'eq.' + companyRow.id,order:'name.asc' });
  const link = new URL(location.pathname,location.origin);
  link.searchParams.set('company',companyRow.id);
  const localMonths = Object.keys(localWorkspace?.months || {}).sort().reverse();
  main.innerHTML = `<div class="portal-actions"><h1>${safe(companyRow.name)} employee access</h1><button class="button secondary" data-sign-out>Sign out</button></div>
    <section class="portal-card"><h2>Publish payroll</h2>
    <p>Only publish payroll to the company’s employees. Employees see their own records.</p>
    ${localMonths.length ? `<form data-action="publish"><label>Payroll month <select name="month">${localMonths.map(month => `<option value="${month}">${monthName(month + '-01')}</option>`).join('')}</select></label>
    <button class="button primary" type="submit">Publish selected month</button></form>` :
    '<p>Import attendance and enter employee salaries in the payroll workspace on this browser first.</p>'}
    </section>
    <section class="portal-card"><h2>Employee portal link</h2><p><a href="${safe(link.href)}">${safe(link.href)}</a></p>
    <p>Give each employee their own Register Number privately.</p>
    <div class="portal-owner-table"><table><thead><tr><th>Employee</th><th>Employee ID</th><th>Registration</th></tr></thead>
    <tbody>${employees.map(employee => `<tr><td>${safe(employee.name)}</td><td>${safe(employee.job_id)}</td>
    <td>${employee.user_id ? 'Registered' : `<form data-action="issue">
    <input type="hidden" name="jobId" value="${safe(employee.job_id)}"><button class="button secondary" type="submit">Issue Register Number</button>
    <code data-issued></code></form>`}</td></tr>`).join('')}</tbody></table></div>
    ${employees.length ? '' : '<p>Employee accounts will appear here after you publish a month.</p>'}</section>`;
}

async function publish(data) {
  const month = String(data.get('month'));
  const draft = localWorkspace?.months[month];
  if (!draft) throw Error('Select a saved payroll month.');
  const rows = portalMonth(draft);
  if (!rows.length) throw Error('There are no employees with a resolved identity and salary in this month.');
  await rpc('publish_payroll_month',{ target_company:companyRow.id,target_month:month + '-01',employee_rows:rows });
  await ownerScreen();
  tell(`Published ${monthName(month + '-01')} for ${rows.length} employees.`);
}

async function issue(data,form) {
  const code = await rpc('issue_payroll_registration',{ target_company:companyRow.id,target_employee:data.get('jobId') });
  form.querySelector('[data-issued]').textContent = code.match(/.{4}/g).join('-');
  tell('Register Number issued. It expires in seven days.');
}

function dailyRow(row) {
  const day = row.details;
  const premiums = (day.otPay || 0) + (day.doublePay || 0) + (day.saturdayPay || 0) + (day.poyaPay || 0);
  return `<details><summary>${safe(row.worked_on)} · ${safe(day.status)}${day.worked == null ? '' : ` · ${hours(day.worked)}`}</summary>
    ${day.worked == null ? '' : `<dl class="portal-lines"><div><dt>IN / OUT</dt><dd>${time(day.inSeconds)} / ${time(day.outSeconds)}</dd></div>
    <div><dt>Regular time</dt><dd>${hours(row.regular_minutes)}</dd></div>
    <div><dt>OT</dt><dd>${hours(row.overtime_minutes)} · ${money(day.otPay)}</dd></div>
    <div><dt>Double OT</dt><dd>${hours(row.double_overtime_minutes)} · ${money(day.doublePay)}</dd></div>
    ${day.saturdayPay ? `<div><dt>Saturday extra OT</dt><dd>${money(day.saturdayPay)}</dd></div>` : ''}
    ${day.poyaPay ? `<div><dt>Poya pay</dt><dd>${money(day.poyaPay)}</dd></div>` : ''}
    <div><dt>Daily OT and premiums</dt><dd>${money(premiums)}</dd></div></dl>`}
    </details>`;
}

async function employeeScreen(month) {
  const choice = months.find(item => item.month === month);
  const next = new Date(month + 'T00:00:00Z');
  let days = [];
  if (choice) {
    next.setUTCMonth(next.getUTCMonth() + 1);
    days = await get('payroll_daily',{ select:'worked_on,regular_minutes,overtime_minutes,double_overtime_minutes,details',
      company_id:'eq.' + company,job_id:'eq.' + employeeRow.job_id,worked_on:'gte.' + month,
      and:`(worked_on.lt.${next.toISOString().slice(0,10)})`,order:'worked_on.desc' });
  }
  main.innerHTML = `<div class="portal-actions"><h1>${safe(employeeRow.name)}</h1><button class="button secondary" data-sign-out>Sign out</button></div>
    ${!choice ? '<section class="portal-card"><p>Your owner has not published a payroll month yet.</p></section>' : `
      <div class="portal-actions"><label>Payroll month <select data-month>${months.map(item =>
        `<option value="${item.month}"${item.month === month ? ' selected' : ''}>${monthName(item.month)}</option>`).join('')}</select></label>
      ${choice.approved ? '<button class="button secondary" data-print>Print / Save PDF</button>' : '<strong>Draft estimate</strong>'}</div>
      <section class="portal-grid">
      <div class="portal-card">Basic salary<strong>${money(choice.pay.basic)}</strong></div>
      <div class="portal-card">${choice.approved ? 'Approved net before tax' : 'Estimated net before tax'}<strong>${money(choice.pay.net)}</strong></div></section>
      <section class="portal-card"><h2>${monthName(month)} salary breakdown</h2><dl class="portal-lines">${Object.entries(employeePayFields)
        .filter(([key]) => Number.isSafeInteger(choice.pay[key])).map(([key,label]) =>
          `<div><dt>${label}</dt><dd>${money(choice.pay[key])}</dd></div>`).join('')}</dl></section>
      <section class="portal-card portal-days"><h2>Daily attendance and overtime</h2>
      <p>Daily amounts show OT and premiums. Basic salary and allowances are shown in the monthly breakdown.</p>
      ${days.length ? days.map(dailyRow).join('') : '<p>No attendance records were published for this month.</p>'}</section>`}`;
}

main.addEventListener('submit',async event => {
  event.preventDefault();
  const form = event.target;
  const button = form.querySelector('[type=submit]');
  button.disabled = true;
  tell('');
  try {
    const data = new FormData(form);
    if (form.dataset.action === 'login') await signIn(data);
    if (form.dataset.action === 'register') await register(data);
    if (form.dataset.action === 'publish') await publish(data);
    if (form.dataset.action === 'issue') await issue(data,form);
  } catch (error) { tell(error.message,true); }
  finally { button.disabled = false; }
});
main.addEventListener('change',async event => {
  if (!event.target.matches('[data-month]')) return;
  try { await employeeScreen(event.target.value); } catch (error) { tell(error.message,true); }
});
main.addEventListener('click',async event => {
  const button = event.target.closest('button');
  if (button?.dataset.screen) { tell(''); loginScreen(button.dataset.screen); }
  if (button?.hasAttribute('data-print')) window.print();
  if (button?.hasAttribute('data-sign-out')) {
    try { await api('/auth/v1/logout?scope=local',{ method:'POST' }); } catch {}
    session = null; employeeRow = null; months = []; employees = []; localWorkspace = null;
    tell(''); loginScreen();
  }
});
loginScreen(!ownerMode && route.searchParams.has('register') ? 'register' : 'login');
