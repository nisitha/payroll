const root = document.querySelector('#shared-root');
const modal = document.querySelector('#shared-modal');
const notice = document.querySelector('#shared-notice');
const platform = location.pathname === '/platform';
document.body.classList.add('trial-dark');
const esc = value => String(value ?? '').replace(/[&<>"']/g,char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[char]);
const lkr = new Intl.NumberFormat('en-LK',{ minimumFractionDigits:2,maximumFractionDigits:2 });
const dateFormat = new Intl.DateTimeFormat('en',{ dateStyle:'medium',timeZone:'Asia/Colombo' });
const monthFormat = new Intl.DateTimeFormat('en',{ month:'long',year:'numeric',timeZone:'UTC' });
const amount = cents => Number.isSafeInteger(cents) ? lkr.format(cents / 100) : 'Unavailable';
const hours = mins => Number.isSafeInteger(mins) ? Math.floor(mins / 60) + 'h ' + mins % 60 + 'm' : 'Unavailable';
const monthLabel = month => monthFormat.format(new Date(month + '-01T00:00:00Z'));
let user = null, companies = [], slips = [], companyAudit = [], members = [], options = { plans:[] };
let query = '', access = '', submitDialog = null, busy = false, noticeTimer;

async function api(path,method = 'GET',payload) {
  const response = await fetch(path,{ method, ...(payload ? { headers:{'Content-Type':'application/json'},body:JSON.stringify(payload) } : {}) });
  const data = await response.json();
  if (!response.ok) throw Object.assign(Error(data.error),{ status:response.status });
  return data;
}

function shell(title,description,body,actions = '') {
  return `<header class="shared-bar"><a class="brand" href="${platform ? '/platform' : '/shared'}"><span class="pc-brand-mark" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M4 4H14C17.3137 4 20 6.68629 20 10C20 13.3137 17.3137 16 14 16H9V20H4V4Z" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M9 10H14" class="pc-brand-stroke" stroke-width="2.5" stroke-linecap="round"/></svg><i></i></span>
      <span><span class="pc-wordmark">Pixel<b>Craft</b></span><span class="brand-sub">${platform ? 'Platform administration' : 'PAYROLL'}</span></span></a>
    <div class="heading-actions">${user ? `<span class="shared-role">${esc(user.role)}</span><button type="button" class="button" data-action="signout">Sign out</button>` : ''}</div></header>
    <main id="shared-main" tabindex="-1">
      <header class="shared-hero"><div><p class="pill violet">Local test workspace</p><h1>${title}</h1><p>${description}</p></div>${actions}</header>${body}</main>`;
}

function badge(value) {
  return `<span class="pill ${['active','Approved'].includes(value) ? 'green' : value === 'suspended' ? 'amber' : 'violet'}">${esc(value)}</span>`;
}

function btn(label,action,id,primary = false) {
  return `<button type="button" class="button ${primary ? 'primary' : 'secondary'}" data-action="${action}"${id ? ` data-id="${esc(id)}"` : ''}>${label}</button>`;
}

function field(label,name,value = '',extra = '') {
  return `<label class="field"><span>${label}</span><input name="${name}" value="${esc(value)}" ${extra}></label>`;
}

function pick(label,name,choices,selected) {
  return `<label class="field"><span>${label}</span><select name="${name}">${choices.map(([value,text]) =>
    `<option value="${esc(value)}" ${value === selected ? 'selected' : ''}>${esc(text)}</option>`).join('')}</select></label>`;
}

function showDialog(title,html,handler,submitLabel = 'Save') {
  submitDialog = handler;
  modal.innerHTML = `<form><header class="modal-head"><h2 id="shared-modal-title" tabindex="-1" autofocus>${title}</h2>
    ${btn('Close','close')}</header><div class="modal-body">${html}<p class="form-error" role="alert" hidden></p></div>
    ${handler ? `<footer class="modal-foot">${btn('Cancel','close')}<button class="button primary">${submitLabel}</button></footer>` : ''}</form>`;
  if (!modal.open) modal.showModal();
}

function signal(message) {
  clearTimeout(noticeTimer);
  notice.textContent = message;
  noticeTimer = setTimeout(() => { notice.textContent = ''; },5000);
}

function companyCards() {
  const term = query.trim().toLowerCase();
  const filtered = companies.filter(company =>
    (!term || [company.name,company.plan,company.management].some(value => value.toLowerCase().includes(term))) && (!access || company.access === access));
  const cards = document.querySelector('#company-cards');
  if (!cards) return;
  cards.innerHTML = filtered.length ? filtered.map(company => `<article class="platform-company">
    <div class="platform-company-head"><h3>${esc(company.name)}</h3>${badge(company.access)}</div>
    <small class="company-id">Company ID ${esc(company.id)}</small>
    <dl><div><dt>Plan</dt><dd>${esc(company.plan)}</dd></div><div><dt>Effective date</dt><dd>${esc(company.effective_on)}</dd></div>
      <div><dt>Tracked staff</dt><dd>${company.staff_usage} / ${company.staff_limit}</dd></div>
      <div><dt>Management status</dt><dd>${esc(company.management)}</dd></div>
      <div><dt>Renewal date</dt><dd>${esc(company.renewal_on || '—')}</dd></div>
      ${company.pending_plan ? `<div><dt>Scheduled plan</dt><dd>${esc(company.pending_plan)} · ${esc(company.pending_on)}</dd></div>` : ''}</dl>
    ${company.subscription?.managed ? `<p class="trial-company-status">${badge(company.subscription.status)}${company.subscription.requestedPlan ?
      ' · Request: ' + esc(company.subscription.requestedPlan) : ''}</p>` : ''}
    <div class="heading-actions">${btn('Change settings','edit-company',company.id)}${btn('History','company-history',company.id)}
      ${company.subscription?.managed ? btn('Activate plan','activate-plan',company.id,true) : ''}</div></article>`).join('') :
    '<p class="platform-empty">No companies match this view.</p>';
}

function renderPlatform() {
  const active = companies.filter(company => company.access === 'active').length;
  const summary = [['Businesses',companies.length,'indigo'],['Active',active,'teal'],['Suspended',companies.length - active,'amber'],
    ['Tracked staff',companies.reduce((sum,company) => sum + company.staff_usage,0),'violet']];
  root.innerHTML = shell('Platform overview','Manage company access, plan dates and staff limits. Billing is handled separately.',
    `<section class="platform-kpis" aria-label="Account totals">${summary.map(([label,total,tone]) => `<article class="tone-${tone}">
      <h2>${label}</h2><strong>${total}</strong></article>`).join('')}</section>
    <section class="panel platform-directory"><div class="panel-head"><div><h2>Businesses</h2><p>Search account and plan information.</p></div>
      <div class="platform-search">${field('Search companies','companySearch',query,'type="search" autocomplete="off"')}
      ${pick('Access','companyAccess',[['','All access states'],['active','Active'],['suspended','Suspended']],access)}</div></div>
      <div class="platform-companies" id="company-cards"></div></section>`,
    btn('Add test business','add-company',null,true));
  companyCards();
}

function historyMarkup(records, showDetails = false) {
  return records.length ? `<ul class="review-list shared-history">${records.map(record => {
    const detail = JSON.parse(record.details);
    const change = detail.to ? [detail.to.plan,detail.to.access,detail.to.effectiveOn].filter(Boolean).join(' · ') :
      [detail.plan,detail.effectiveOn].filter(Boolean).join(' · ');
    return `<li><div><strong>${esc(record.event)}</strong>
      <small>${esc(dateFormat.format(new Date(record.occurred_at)))}${record.actor ? ' · ' + esc(record.actor) : ''}</small>
      ${showDetails && change ? `<small>${esc(change)}</small>` : ''}
      ${showDetails && detail.reason ? `<small>${esc(detail.reason)}</small>` : ''}
      ${Array.isArray(detail.changedMonths) && detail.changedMonths.length ? `<small>${esc(detail.changedMonths.join(', '))}</small>` : ''}</div></li>`;
  }).join('')}</ul>` : '<p class="platform-empty">No activity has been recorded.</p>';
}

function renderCompany() {
  if (user.role !== 'employee') {
    const plan = user.entitlement;
    const plans = plan?.managed ? options.plans.filter(item => item.price >= plan.price &&
      (item.key !== plan.key || plan.status !== 'active')) : [];
    const status = plan?.managed ? `<section class="panel"><div class="panel-head"><div><h2>${esc(plan.name)} plan</h2>
      <p>${plan.readOnly ? 'Trial ended. Existing payroll is read-only.' : plan.status === 'trial' ?
      'Trial ends ' + esc(new Date(plan.expiresAt).toLocaleString('en-LK',{ timeZone:'Asia/Colombo',dateStyle:'medium',timeStyle:'short' })) :
      'Manually activated plan'} · Up to ${plan.cap} employees</p></div>${badge(plan.status)}</div>
      <div class="panel-body heading-actions">${plan.requestedPlan ? badge('Request: ' + plan.requestedPlan) : ''}
      ${!options.pilot && user.role === 'owner' && plans.length ? btn('Request activation or upgrade','upgrade',null,true) : ''}</div></section>` : '';
    const team = !options.pilot && ['owner','admin'].includes(user.role) ? plan?.managed && !plan.members ?
      `<section class="panel"><div class="panel-head"><div><h2>Company team and employee access</h2>
      <p>Business. Example: employees can open their own approved statements, and payroll staff can prepare drafts.</p></div>${badge('Business required')}</div></section>` :
      `<section class="panel"><div class="panel-head"><div><h2>Company team</h2><p>Local accounts and payroll access for this company.</p></div>
        ${plan?.readOnly ? badge('Read-only') : btn('Add team account','add-member')}</div>
      ${members.length ? `<ul class="review-list">${members.map(member => `<li><strong>${esc(member.email)}</strong>${badge(member.role)}</li>`).join('')}</ul>` : ''}</section>` : '';
    root.innerHTML = shell('Company payroll','Open your company’s payroll workspace and review recent activity.',
      status + team + `<section class="panel"><div class="panel-head"><h2>Company activity</h2></div>${historyMarkup(companyAudit)}</section>`,
      '<a class="button primary" href="/shared/payroll">Open company payroll</a>');
    return;
  }
  root.innerHTML = shell('My approved payslips','View the approved statements issued for your employee account.',
    `<section class="panel"><div class="panel-head"><h2>Approved statements</h2></div>${slips.length ?
      `<ul class="review-list employee-statements">${slips.map(slip => `<li><div><strong>${monthLabel(slip.month)}</strong>
      <small>Net before tax · LKR ${amount(slip.pay.net)}</small></div>${btn('View statement','view-slip',slip.month)}</li>`).join('')}</ul>` :
      '<p class="platform-empty">Your approved statements will appear here.</p>'}</section>`);
}

function signIn(message = '') {
  if (options.pilot) {
    root.innerHTML = shell('Sign in to PixelCraft Payroll','Restricted pilot for invited Google accounts.',
      `<section class="panel shared-auth pc-login-card"><div class="panel-head"><h2>Company sign-in</h2></div>
        <div class="panel-body pc-trial-steps">${message ? `<p class="form-error" role="alert">${esc(message)}</p>` : ''}
          <p>Use fictional payroll and attendance data during the pilot.</p>
          <a class="button primary pc-cta" href="/auth/google/start?return=1">Sign in with Google</a>
          <a href="/signup">Choose a trial plan</a></div></section>`);
    return;
  }
  root.innerHTML = shell(platform ? 'Platform sign-in' : 'Sign in to PixelCraft Payroll',
    platform ? 'Separate account access for PixelCraft platform administrators.' : 'Your attendance, overtime and payroll in one place.',
    `<section class="panel shared-auth"><div class="panel-head"><h2>Sign in</h2></div>
      <form id="shared-login" class="panel-body">${field('Email address','email','','type="email" autocomplete="username" required')}
      ${field('Password','password','','type="password" autocomplete="current-password" required')}
      <p class="form-error" role="alert"${message ? '' : ' hidden'}>${esc(message)}</p>
      <button class="button primary pc-cta">Sign in <svg class="pc-arrow" viewBox="0 0 24 24" width="16" height="16" fill="none" aria-hidden="true"><path d="M7 17 17 7M7 7h10v10" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button></form>
      ${platform ? '' : `<div class="panel-foot heading-actions">${options.google ? '<a class="button" href="/auth/google/start?return=1">Sign in with Google</a>' : ''}
        <a class="button" href="/signup">Choose a trial plan</a><a class="button" href="/sample">Sample payroll</a></div>`}</section>`);
  if (!platform) {
    const main = root.querySelector("#shared-main");
    const card = main.querySelector(".shared-auth");
    if (card) {
      main.classList.add("pc-login-main");
      main.setAttribute("aria-labelledby","pc-login-title");
      const grid = document.createElement("div");
      grid.className = "pc-login-grid";
      grid.innerHTML = "<section class=\"pc-login-intro\"><p class=\"pc-kicker\"><span></span> PIXELCRAFT PAYROLL</p><h1 id=\"pc-login-title\">From clock-in<br>to <em class=\"pc-script\">payday.</em></h1><p>Attendance, overtime and monthly payroll, in one workspace.</p><div class=\"pc-proof\"><span>Attendance CSV</span><span>Payroll review</span><span>A4 payslips</span></div></section>";
      card.classList.add("pc-login-card");
      grid.append(card);
      main.replaceChildren(grid);
    }
  }
}

async function load() {
  try { user = await api('/api/session'); }
  catch (error) { user = null; signIn(error.status === 401 ? '' : error.message); return; }
  if (platform && user.role !== 'platform-admin' || !platform && user.role === 'platform-admin') {
    root.innerHTML = shell('Choose your workspace','Use the area assigned to your account.',
      platform ? '<a class="button primary" href="/shared">Open company portal</a>' : '<a class="button primary" href="/platform">Open PixelCraft</a>');
    return;
  }
  if (platform) { companies = await api('/api/platform/tenants'); renderPlatform(); }
  else {
    if (user.role === 'employee') slips = await api('/api/slips');
    else {
      companyAudit = await api('/api/company/history');
      members = !options.pilot && ['owner','admin'].includes(user.role) && user.entitlement.members ? await api('/api/company/members') : [];
    }
    renderCompany();
  }
}

function companyEditor(company) {
  const date = new Intl.DateTimeFormat('sv-SE',{ timeZone:'Asia/Colombo' }).format(new Date());
  const fixed = company?.subscription?.managed;
  showDialog(company ? 'Change company settings' : 'Add test business', `
    ${field('Company display name','name',company?.name,'required maxlength="120"')}
    <div class="form-grid">${fixed ? '<p class="muted">Use Activate plan for subscription or staff-limit changes.</p>' :
      pick('Plan','plan',['Starter','Growth','Business'].map(plan=>[plan,plan]),company?.pending_plan || company?.plan || 'Starter') +
      field('Staff limit','staffLimit',company?.pending_limit || company?.staff_limit || 1,'type="number" min="1" max="100000" required') +
      field('Plan effective date','effectiveOn',company?.pending_on || company?.effective_on || date,'type="date" required')}
    ${pick('Management status','management',[['trial','Trial'],['renewal','Renewal'],['manual','Manual']],company?.management || 'trial')}
    ${field('Renewal date','renewalOn',company?.renewal_on,'type="date"')}
    ${company ? pick('Company access','access',[['active','Active'],['suspended','Suspended']],company.access) : ''}</div>
    ${company ? `<label class="field"><span>Reason for change</span><textarea name="reason" maxlength="300" rows="2" required></textarea></label>
      <p class="muted">Suspension signs out this company’s accounts. A future plan takes effect on its chosen date.</p>` : ''}
    <label class="check"><input type="checkbox" name="confirm" required> Confirm ${company ? 'these company settings' : 'creating a synthetic test company'}</label>`,
    async data => {
      const payload = { ...Object.fromEntries(data), confirm:data.has('confirm'), staffLimit:Number(data.get('staffLimit')) };
      if (fixed) Object.assign(payload,{ plan:company.plan, staffLimit:company.staff_limit,effectiveOn:company.effective_on });
      if (company) payload.revision = company.revision;
      await api(company ? '/api/platform/tenants/' + company.id : '/api/platform/tenants',company ? 'PUT' : 'POST',payload);
      await load();
      signal(company ? 'Company settings saved.' : 'Test company added.');
    }, company ? 'Confirm changes' : 'Create test business');
  modal.classList.add('dialog-long');
}

const planOptions = list => list.map(plan => [plan.key,plan.name + ' · Rs ' + plan.price + ' / month · ' + plan.cap + ' employees']);
function activationDialog(company) {
  const subscription = company.subscription;
  const choices = options.plans.filter(item => item.price >= subscription.price);
  showDialog('Activate company plan', `<p>${esc(company.name)}. This records a manual activation and retains existing payroll records.</p>
    ${pick('Plan','plan',planOptions(choices),subscription.requestedPlan || subscription.key)}
    <label class="field"><span>Reason</span><textarea name="reason" required maxlength="300"></textarea></label>
    <label class="check"><input type="checkbox" name="confirm" required> Confirm manual activation</label>`, async data => {
    await api('/api/platform/tenants/' + company.id + '/activate','POST',{
      ...Object.fromEntries(data),confirm:data.has('confirm'),revision:company.revision,
    });
    await load();
    signal('Company plan activated.');
  },'Activate plan');
}

function upgradeDialog() {
  const plan = user.entitlement;
  const choices = options.plans.filter(item => item.price >= plan.price && (item.key !== plan.key || plan.status !== 'active'));
  showDialog('Request a plan', `<p>Requests appear in PixelCraft Admin for manual review.</p>
    ${pick('Plan','plan',planOptions(choices),plan.requestedPlan || plan.key)}`, async data => {
    await api('/api/company/upgrade','POST',{ plan:data.get('plan') });
    await load();
    signal('Plan request saved.');
  },'Submit request');
}

function memberDialog() {
  showDialog('Add company account', `${field('Email address','email','','type="email" required maxlength="200"')}
    ${pick('Role','role',[['payroll','Payroll staff'],['admin','Company admin'],['employee','Employee self-service']],'payroll')}
    ${field('Job ID for employee accounts','employeeId','','maxlength="1000"')}
    ${field('Local account password','password','','type="password" minlength="12" maxlength="256" required autocomplete="new-password"')}
    <p class="muted">This creates a local company account. No message is sent.</p>`, async data => {
    await api('/api/company/members','POST',Object.fromEntries(data));
    await load();
    signal('Company account added.');
  },'Create account');
}

function viewSlip(month) {
  const slip = slips.find(item => item.month === month);
  if (!slip) return;
  const pay = slip.pay;
  showDialog('Approved payroll statement', `<section class="shared-slip">
    ${slip.brandingName ? `<p><strong>${esc(slip.brandingName)}</strong></p>` : ''}
    <p>${esc(slip.name)} · Job ID ${esc(slip.id)} · ${monthLabel(slip.month)}</p>
    <dl>${[['Basic salary',pay.basic],['Monthly allowances',pay.allowance],['Overtime',pay.overtime],['Double overtime',pay.doubleOvertime],
      ...(pay.additionalEarnings ? [['Additional earnings',pay.additionalEarnings]] : []),['Gross earnings',pay.gross],
      ['Employee EPF',pay.employeeEPF],...(pay.advances ? [['Advance recovery',pay.advances]] : []),
      ...(pay.leaveDeduction ? [['Leave and no-pay deductions',pay.leaveDeduction]] : []),
      ...(pay.otherDeductions ? [['Other deductions',pay.otherDeductions]] : []),['Net before tax',pay.net]]
      .map(([label,value])=>`<div><dt>${label}</dt><dd>${amount(value)}</dd></div>`).join('')}</dl>
    <p class="muted">LKR · Regular ${hours(slip.counts.regular)} · OT ${hours(slip.counts.ot)} · Double OT ${hours(slip.counts.double)}</p>
    <p class="muted">Approval applies to the payroll record only.</p></section>`,null);
}

document.addEventListener('click', async event => {
  const button = event.target.closest('[data-action]');
  if (!button || busy) return;
  try {
    const { action,id } = button.dataset;
    if (action === 'close') { modal.close(); return; }
    modal.classList.remove('dialog-long');
    if (action === 'signout') { await api('/api/sign-out','POST',{}); await load(); }
    if (action === 'add-company') companyEditor(null);
    if (action === 'edit-company') companyEditor(companies.find(company => company.id === id));
    if (action === 'activate-plan') activationDialog(companies.find(company => company.id === id));
    if (action === 'upgrade') upgradeDialog();
    if (action === 'add-member') memberDialog();
    if (action === 'company-history') showDialog('Company change history',historyMarkup(await api('/api/platform/tenants/' + id + '/history'),true),null);
    if (action === 'view-slip') viewSlip(id);
  } catch (error) { signal(error.message); }
});

document.addEventListener('input',event => {
  if (event.target.name === 'companySearch') { query = event.target.value; companyCards(); }
});
document.addEventListener('change',event => {
  if (event.target.name === 'companyAccess') { access = event.target.value; companyCards(); }
});

document.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy) return;
  const login = event.target.id === 'shared-login';
  if (!login && !submitDialog) return;
  const errorBox = event.target.querySelector('[role=alert]');
  const submit = event.target.querySelector('button.primary');
  busy = submit.disabled = true;
  errorBox.hidden = true;
  try {
    const data = new FormData(event.target);
    if (login) { await api('/api/sign-in','POST',Object.fromEntries(data)); await load(); }
    else { await submitDialog(data); modal.close(); }
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
    errorBox.scrollIntoView({ block:'nearest' });
  } finally { busy = submit.disabled = false; }
});

try { options = await api('/api/signup/options').catch(() => options); await load(); }
catch (error) { signIn(error.message); }
