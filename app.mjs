import { calculate, coverage, planAttendanceImport, applyAttendanceImport, approve, manualInterval, parseAttendance, groMarketPolicy, poyaDates,
  validDate, effectiveShift, effectivePolicy, requiresEPFBasisReview, legacyApprovedEPF, DEFAULT_POLICY,
  addManualPunchTimes, voidManualPunch, updateLeave, addAdjustment, voidAdjustment, LEAVE_TYPES, ADJUSTMENT_TYPES, payrollRegister } from './payroll.mjs';
import { openStore, loadWorkspace, saveWorkspace, createBackup, readBackup, planBackupRestore,
  readPNG, MAX_BACKUP_BYTES, statementZip, COMPANY_DETAIL_LIMITS } from './storage.mjs';
import { initialWorkspace, initialSampleWorkspace, SYNTHETIC_CSV } from './demo.mjs';

const app = document.querySelector('#app');
const modal = document.querySelector('#modal');
const notice = document.querySelector('#notice');
const sharedMode = location.pathname === '/shared/payroll';
const publicSample = document.body.hasAttribute('data-public-sample');
const sampleOnly = publicSample || location.pathname === '/sample';
const sampleReturn = publicSample ? '../' : '/signup';
const sampleReturnLabel = publicSample ? 'Back to PixelCraft Payroll' : 'Return to signup';
const themeKey = 'pixelcraft-payroll-theme';
const startWithGroMarket = document.body.hasAttribute('data-gro-market') ||
  new URLSearchParams(location.search).get('policy') === 'gro-market';
let darkTheme = false;
try { darkTheme = localStorage.getItem(themeKey) === 'dark'; } catch {}

function applyTheme() {
  document.body.classList.toggle('pixelcraft-payroll', darkTheme);
  document.querySelector('meta[name="theme-color"]').content = darkTheme ? '#080d0d' : '#f5f6fb';
  document.querySelector('[data-action="toggle-theme"]')?.setAttribute('aria-pressed', String(darkTheme));
}
applyTheme();

const pixelCraftMark = `<span class="pc-brand-mark" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M4 4H14C17.3137 4 20 6.68629 20 10C20 13.3137 17.3137 16 14 16H9V20H4V4Z" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M9 10H14" class="pc-brand-stroke" stroke-width="2.5" stroke-linecap="round"/></svg><i></i></span>`;

const workspaceBrand = `<span class="logo workspace-light" aria-hidden="true">P</span><span class="workspace-dark" aria-hidden="true">${pixelCraftMark}</span><span><span class="workspace-wordmark">Pixel<b>Craft</b></span> <span class="brand-sub">Payroll</span></span>`;
const currency = new Intl.NumberFormat('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const monthFormat = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const shortMonth = new Intl.DateTimeFormat('en', { month: 'short', year: '2-digit', timeZone: 'UTC' });
const attendanceDateFormat = new Intl.DateTimeFormat('en', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
const colomboDateFormat = new Intl.DateTimeFormat('en', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Colombo' });
const compactAmount = new Intl.NumberFormat('en-LK', { notation: 'compact', maximumFractionDigits: 1 });
const nav = [['run','overview','Payroll run','Payroll'],['roster','employees','Employee setup','Employees'],
  ['policy','rules','Pay rules','Rules'],['history','history','Payroll history','History']];
const week = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[char]);
const monthLabel = month => month ? monthFormat.format(new Date(month + '-01T00:00:00Z')) : 'Select a month';
const money = cents => cents == null ? '—' : currency.format(cents / 100);
const hours = mins => Math.floor(mins / 60) + 'h ' + mins % 60 + 'm';
const countLabel = (count, unit) => `${count} ${unit}${count === 1 ? '' : 's'}`;
const timeText = secs => String(Math.floor(secs / 3600) % 24).padStart(2,'0') + ':' + String(Math.floor(secs / 60) % 60).padStart(2,'0') +
  (secs % 60 ? ':' + String(secs % 60).padStart(2,'0') : '') + (secs >= 86400 ? ' +1d' : '');
const opt = (value, label, current) => `<option value="${esc(value)}"${value === current ? ' selected' : ''}>${esc(label)}</option>`;
const advancedActions = new Set(['manual-punch','void-punch','leave','adjustment','void-adjustment','reports','export-register','export-ot','add-reviewed-date']);
const writeActions = new Set(['import','employee','day','edit-rules','confirm-rules','approve','issue','identity','edit-branding','backup-restore',
  'manual-punch','void-punch','leave','adjustment','void-adjustment','add-reviewed-date']);
function actionGate(action) {
  const access = sharedAccount?.entitlement;
  if (sampleOnly && writeActions.has(action)) return 'sample';
  if (access?.managed && !access.advanced && advancedActions.has(action)) return 'growth';
  if (access?.readOnly && writeActions.has(action)) return 'expired';
  return '';
}
const btn = (label, action, style = 'secondary', attrs = '') => {
  const gate = actionGate(action);
  return gate ? `<button type="button" class="button secondary feature-gated" data-action="show-gate" data-gate="${gate}">${label}
    <span class="gate-indicator" aria-label="${gate === 'growth' ? 'Growth required' : 'Read-only'}">${gate === 'growth' ? 'Growth' : 'Locked'}</span></button>` :
    `<button type="button" class="button ${style}" data-action="${action}" ${attrs}>${label}</button>`;
};
const pill = (label, tone = '') => `<span class="pill ${tone}">${esc(label)}</span>`;
const field = (label, name, value, attrs = '') => `<label class="field"><span>${label}</span><input name="${name}" value="${esc(value)}" ${attrs}></label>`;
const select = (label, name, options, current) => `<label class="field"><span>${label}</span><select name="${name}">${options.map(([v,l]) => opt(v,l,current)).join('')}</select></label>`;
const rawId = id => `data-id="${esc(id)}"`;
const errorBox = '<p class="form-error" role="alert" hidden></p>';

let db, workspace, key = 'live', page = 'run', selectedId = '', saving = false, noticeTimer;
let formHandler = null, importData = null, importSource = '';
let attendanceDate = '', attendanceView = 'calendar';
let backupPreview = null, logoPaint = Promise.resolve();
let printBatch = null, reportFrom = '', reportTo = '';
let sharedAccount = null, sharedReport = [], accessTimer;
let detailSource = 'run';
const draft = () => workspace.months[workspace.selected];
const result = () => draft() ? calculate(draft(), draft().roster) : null;
const personById = id => result()?.people.find(person => person.id === id);

function epfWarning(active) {
  if (legacyApprovedEPF(active)) return '<p class="panel panel-body form-error">Legacy EPF basis. This approved snapshot used a gross basis that could include overtime. Review it before relying on its EPF amounts.</p>';
  if (active && !active.snapshot && requiresEPFBasisReview(active.policy)) {
    return '<p class="panel panel-body form-error">EPF policy review required. Draft EPF now excludes overtime. Confirm the corrected EPF basis in Pay rules before approving this month.</p>';
  }
  return '';
}

function tell(message, error = false) {
  clearTimeout(noticeTimer);
  notice.textContent = message;
  notice.className = error ? 'visible negative' : 'visible';
  noticeTimer = setTimeout(() => { notice.className = ''; }, 5000);
}

async function commit(next) {
  if (sampleOnly || sharedAccount?.entitlement?.readOnly) throw Error('This workspace is read-only.');
  if (saving) throw Error('A save is already in progress.');
  saving = true;
  try {
    workspace = sharedMode ? await sharedRequest('/api/workspace',{ ...next, revision:next.revision + 1 }) :
      await saveWorkspace(db, key, next);
    if (sharedAccount?.entitlement?.managed) await refreshEntitlement();
  }
  finally { saving = false; }
}

async function sharedRequest(path,payload,method = 'PUT') {
  const reply = await fetch(path,payload ? { method,headers:{'Content-Type':'application/json'},body:JSON.stringify(payload) } : {});
  const value = await reply.json();
  if (!reply.ok) throw Error(value.error);
  return value;
}
async function refreshEntitlement() {
  try { sharedAccount = await sharedRequest('/api/session'); trackExpiry(); }
  catch {}
}
function setDraft(value, extra = {}) {
  return commit({ ...workspace, ...extra, months: { ...workspace.months, [workspace.selected]: value } });
}
function editable() {
  if (sampleOnly || sharedAccount?.entitlement?.readOnly) throw Error('This workspace is read-only.');
  if (!draft() || draft().snapshot) throw Error('This month is locked.');
  return draft();
}
async function switchWorkspace(next) {
  if (saving) return;
  const saved = await loadWorkspace(db,next);
  workspace = saved || initialWorkspace(next);
  if (next === 'live' && startWithGroMarket) {
    workspace.policy = groMarketPolicy(workspace.policy);
    workspace.months = Object.fromEntries(Object.entries(workspace.months).map(([month,draft]) => {
      if (draft.snapshot) return [month,draft];
      const policy = groMarketPolicy(draft.policy,month);
      if (JSON.stringify(policy) === JSON.stringify(draft.policy)) return [month,draft];
      return [month,{ ...draft, policy, rulesConfirmed:false }];
    }));
  }
  key = next;
  page = 'run';
  selectedId = '';
  reportFrom = reportTo = '';
  render();
}

function dialog(title, body, handler, label = 'Save', { full = false, icon = 'rules', tone = 'indigo' } = {}) {
  formHandler = handler;
  modal.className = `tone-${tone}${full ? ' dialog-long' : ''}`;
  modal.innerHTML = `<form><header class="modal-head"><div class="modal-heading"><span class="surface-icon">${dashIcon(icon)}</span>
    <h2 id="modal-title" tabindex="-1" autofocus>${title}</h2></div>${btn(dashIcon('close'),'close','icon','aria-label="Close"')}</header>
    <div class="modal-body">${body}${errorBox}</div>
    <footer class="modal-foot">${btn('Cancel','close')}<button class="button primary" type="submit">${label}</button></footer></form>`;
  if (!modal.open) modal.showModal();
  else modal.querySelector('h2').focus();
}

function render() {
  const data = result(), active = draft();
  const months = Object.keys(workspace.months).sort();
  const view = page === 'reports' ? reports() : page === 'settings' ? workspaceSettings() : page === 'detail' ? detail(data) : page === 'run' ? run(data) :
    page === 'roster' ? roster(data) : page === 'history' ? history() : rules();
  app.classList.toggle('dashboard-layout', page === 'run');
  app.classList.toggle('sample-payroll',sampleOnly);
  const access = sharedAccount?.entitlement;
  app.innerHTML = `<aside class="sidebar">
    <a class="brand" href="#main" data-action="run">${workspaceBrand}</a>
    <div class="workspace-label"><span class="workspace-icon">${dashIcon('overview')}</span><span><strong>${sharedMode ? sharedAccount?.pilot ? 'Restricted pilot' : 'Shared test workspace' : sampleOnly ? 'Sample workspace' : key === 'demo' ? 'Demo workspace' : 'Local workspace'}</strong>
      <small>${sharedMode ? 'Synthetic records only' : key === 'demo' ? 'Synthetic data' : 'Sri Lanka · LKR'}</small></span></div>
    <nav class="workspace-nav no-print" aria-label="Workspace">${nav.map(([id, icon, label, short]) => `<button data-action="${id}"${page === id ||
      (page === 'detail' && id === 'run') || (page === 'settings' && id === 'policy') || (page === 'reports' && id === 'history') ?
      ' aria-current="page"' : ''}>${dashIcon(icon)}<span class="nav-wide">${label}</span><span class="nav-short">${short}</span></button>`).join('')}</nav>
    <div class="side-bottom"><button class="switch" data-action="settings">${dashIcon('rules')} Workspace settings</button>
      ${sharedMode ? '<a class="switch" href="/shared">Company portal</a>' : sampleOnly ? `<a class="switch" href="${sampleReturn}">${sampleReturnLabel}</a>` :
        `<button class="switch" data-action="switch">${dashIcon('switch')} ${key === 'demo' ? 'Open local workspace' : 'Explore demo workspace'}</button>`}
      <div class="privacy"><span></span> ${sharedMode ? sharedAccount?.pilot ? 'Invited accounts only' : 'Loopback server' : sampleOnly ? 'Read-only sample' : 'Stored on this device'}</div></div>
  </aside><div class="shell">
    <header class="topbar"><div class="breadcrumbs">Workspace <span>›</span> <strong>${page === 'detail' ? 'Employee payroll' :
      page === 'settings' ? 'Workspace settings' : page === 'reports' ? 'Payroll reports' : nav.find(n => n[0] === page)?.[2]}</strong></div>
      <a class="mobile-brand brand" href="#main" data-action="run">${workspaceBrand}</a>
      <div class="top-actions">${key === 'demo' && !sampleOnly ? pill('DEMO', 'violet') : ''}
      ${months.length ? `<label class="month-select"><span class="sr-only">Payroll month</span><select id="current-month">${months.map(month => opt(month, monthLabel(month), workspace.selected)).join('')}</select></label>` : ''}
      ${active?.snapshot ? pill('Approved','green') : ''}
      ${btn(dashIcon('moon') + '<span class="theme-label">Dark mode</span>', 'toggle-theme', 'secondary theme-switch', `aria-label="Dark mode" aria-pressed="${darkTheme}" title="Dark mode"`)}
      ${sharedMode ? `<a href="/shared" class="button icon mobile-switch" aria-label="Company portal">${dashIcon('switch')}</a>` :
        sampleOnly ? `<a href="${sampleReturn}" class="button icon mobile-switch" aria-label="${sampleReturnLabel}">${dashIcon('switch')}</a>` :
        btn(dashIcon('switch'), 'switch', 'icon mobile-switch', `aria-label="${key === 'demo' ? 'Open local workspace' : 'Explore demo workspace'}"`)}</div>
    </header>
    <main id="main" tabindex="-1">${sampleOnly ? `<div class="sample-context"><strong>Sample payroll</strong><span>Read-only · Fictional data</span>${page === 'run' && !publicSample ? '<a href="/signup">Start your own workspace</a>' : ''}</div>` : ''}
    ${sharedAccount?.pilot ? '<p class="panel panel-body"><strong>Restricted pilot</strong> · Use fictional payroll and attendance data only.</p>' : ''}
    ${access?.managed ? `<div class="subscription-banner"><div><strong>${esc(access.name)} · ${access.status === 'active' ? 'Active' : access.readOnly ? 'Trial ended · Read-only' : '7-day trial'}</strong>
      <p>${access.status !== 'active' ? (access.readOnly ? 'Ended ' : 'Ends ') + esc(new Date(access.expiresAt).toLocaleString('en-LK',{ timeZone:'Asia/Colombo',dateStyle:'medium',timeStyle:'short' })) + ' · ' : ''}${access.staffUsage} / ${access.cap} employees</p></div>
      <a href="/shared" class="button">Plan and access</a></div>` : ''}${view}${printBatch ? `<div class="print-batch">${printBatch.people
      .map(person => payslipStatement(person,printBatch.month,printBatch.approved,printBatch.brand)).join('')}</div>` : ''}</main>
    <footer class="app-footer"><span>PixelCraft Payroll</span><span>Local payroll workspace · LKR</span></footer>
  </div>`;
  logoPaint = paintBrandLogo();
}

function heading(title, description, actions = '') {
  const theme = { roster:['teal','employees'], policy:['violet','rules'], history:['indigo','history'], reports:['indigo','overview'],
    detail:['teal','pay'], settings:['indigo','shield'] };
  const [tone, icon] = theme[page] || theme.history;
  return `<header class="page-heading page-hero tone-${tone}"><div class="page-hero-copy"><h1>${title}</h1><p>${description}</p>
    ${actions ? `<div class="heading-actions">${actions}</div>` : ''}</div><div class="page-hero-art" aria-hidden="true"><span></span><div>${dashIcon(icon)}</div></div></header>`;
}

const dashboardIcons = {
  overview: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M4 10h16m-9 0v10"/>',
  employees: '<circle cx="9" cy="7" r="3"/><path d="M3 19v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2M16 4a3 3 0 0 1 0 6m5 9v-2a4 4 0 0 0-3-3.9"/>',
  rules: '<path d="M5 4v16m7-16v16m7-16v16M3 8h4m3 7h4m3-5h4"/><circle cx="5" cy="8" r="1.5" fill="currentColor"/><circle cx="12" cy="15" r="1.5" fill="currentColor"/><circle cx="19" cy="10" r="1.5" fill="currentColor"/>',
  history: '<path d="M3 11a9 9 0 1 1 2 6M3 5v6h6m3-4v5l3 2"/>',
  switch: '<path d="M4 8h15m-4-4 4 4-4 4M20 16H5m4-4-4 4 4 4"/>',
  shield: '<path d="M12 3l7 3v5c0 4-2.5 7.5-7 10-4.5-2.5-7-6-7-10V6l7-3Z"/><path d="m9 12 2 2 4-4"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  punches: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v5l3 2"/>',
  review: '<path d="M10.3 4.5 3 17a1.4 1.4 0 0 0 1.2 2.1h15.6A1.4 1.4 0 0 0 21 17L13.7 4.5a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4m0 3h.01"/>',
  pay: '<rect x="3" y="6" width="18" height="13" rx="3"/><path d="M3 10h18m-14 5h3"/>',
  upload: '<path d="M12 16V4m-4 4 4-4 4 4M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/>',
  download: '<path d="M12 4v12m-4-4 4 4 4-4M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2"/>',
  search: '<circle cx="10.7" cy="10.7" r="5.7"/><path d="m15 15 4 4"/>',
  calendar: '<rect x="4" y="6" width="16" height="14" rx="2"/><path d="M8 4v4m8-4v4M4 11h16m-11 4h1m4 0h1"/>',
  moon: '<path d="M20.9 13.35A9 9 0 0 1 10.65 3.1 9 9 0 1 0 20.9 13.35Z"/>',
};

const dashIcon = name => `<svg class="dash-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${dashboardIcons[name]}</svg>`;

function sectionTitle(title, description, icon, tone = 'indigo') {
  return `<div class="section-title tone-${tone}"><span class="surface-icon">${dashIcon(icon)}</span><div><h2>${title}</h2>
    ${description ? `<p>${description}</p>` : ''}</div></div>`;
}

function surfaceEmpty(title, message, icon, action = '', tone = 'indigo') {
  return `<div class="surface-empty tone-${tone}"><span class="surface-icon">${dashIcon(icon)}</span><h3>${title}</h3><p>${message}</p>${action}</div>`;
}

function statementBrand(active) {
  return active.snapshot ? active.snapshot.payslipBranding : workspace.branding;
}

const companyFields = { address:'Address', email:'Email', phones:'Phone numbers', registration:'Registration number' };
function companyContact(brand) {
  if (!brand) return '';
  return Object.keys(companyFields).filter(key => brand[key]).map(key =>
    `<p>${key === 'registration' ? 'Reg. ' : ''}${esc(brand[key])}</p>`).join('');
}

function logoBitmap(url) {
  return createImageBitmap(new Blob([readPNG(url).bytes], { type:'image/png' }));
}

async function paintBrandLogo() {
  const canvases = document.querySelectorAll('canvas.brand-canvas');
  if (!canvases.length) return;
  try {
    const brand = printBatch ? printBatch.brand : page === 'detail' ? statementBrand(draft()) : workspace.branding;
    const bitmap = await logoBitmap(brand.logo);
    for (const canvas of canvases) {
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext('2d').drawImage(bitmap,0,0);
    }
    bitmap.close();
  } catch { for (const canvas of canvases) canvas.hidden = true; }
}

async function sanitizeLogo(file) {
  if (file.size > 250000) throw Error('Choose a PNG logo under 250 KB.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let index = 0; index < bytes.length; index += 8192) binary += String.fromCharCode(...bytes.subarray(index,index + 8192));
  let bitmap;
  try { bitmap = await logoBitmap('data:image/png;base64,' + btoa(binary)); }
  catch (error) { throw Error('The logo could not be decoded as a PNG up to 1024 × 1024 pixels.'); }
  const scale = Math.min(1,384 / bitmap.width,192 / bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1,Math.round(bitmap.width * scale));
  canvas.height = Math.max(1,Math.round(bitmap.height * scale));
  canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);
  bitmap.close();
  const logo = canvas.toDataURL('image/png');
  readPNG(logo);
  return logo;
}

function workspaceSettings() {
  const brand = workspace.branding;
  return heading('Workspace settings', sampleOnly ? 'Preview payslip branding and download a sample backup.' : key === 'demo' ? 'Back up the demo and customize its sample payslips.' :
    'Back up this workspace and set the company details shown on payslips.') +
    `<div class="settings-grid">
    <section class="panel workflow-surface"><div class="panel-head">${sectionTitle('Company details and logo','Applies to drafts and new approvals.','pay','teal')}</div>
      <div class="panel-body settings-brand">${brand?.logo ? '<canvas class="brand-canvas" aria-hidden="true"></canvas>' : ''}
      <div><strong>${esc(brand?.name || 'PixelCraft Payroll')}</strong><div class="muted company-contact">${companyContact(brand)}</div></div></div>
      <div class="panel-foot">${btn('Edit company details','edit-branding')}</div></section>
    ${sharedMode || sampleOnly || key !== 'live' ? '' : `<section class="panel workflow-surface"><div class="panel-head">${sectionTitle('Employee Portal','Publish a payroll month and issue Register Numbers.','employees','indigo')}</div>
      <div class="panel-foot"><a class="button secondary" href="./employee.html?owner=1">Manage employee access</a></div></section>`}
    <section class="panel workflow-surface"><div class="panel-head">${sectionTitle('Workspace backup','Save or restore a versioned local copy.','shield','indigo')}</div>
      <div class="panel-body"><p class="muted">Backup files contain private attendance and payroll data. Keep them somewhere secure.</p></div>
      <div class="panel-foot heading-actions">${btn(dashIcon('download') + (sampleOnly ? 'Download sample backup' : 'Export backup'),'backup-export','primary')}
        ${sharedMode ? '' : btn('Preview restore','backup-restore')}</div></section></div>`;
}

function brandingDialog() {
  const brand = workspace.branding;
  dialog('Company details and logo', `${field('Company name','companyName',brand?.name || '', 'maxlength="100"')}
    <label class="field"><span>Address</span><textarea name="address" rows="2" maxlength="${COMPANY_DETAIL_LIMITS.address}">${esc(brand?.address || '')}</textarea></label>
    <div class="form-grid">${Object.entries(companyFields).filter(([key]) => key !== 'address').map(([key,label]) =>
      field(label,key,brand?.[key] || '',`maxlength="${COMPANY_DETAIL_LIMITS[key]}"${key === 'email' ? ' type="email"' : ''}${key === 'phones' ? ' type="tel"' : ''}`)).join('')}</div>
    <label class="file-zone"><strong>Optional PNG logo</strong><input name="companyLogo" type="file" accept="image/png,.png"></label>
    <p class="muted">Use a PNG under 250 KB and up to 1024 × 1024 pixels. Separate multiple phone numbers with commas.</p>
    ${brand?.logo ? check('removeLogo','Remove the saved logo') : ''}`, async data => {
    const name = String(data.get('companyName')).trim();
    const file = data.get('companyLogo');
    if (name.length > 100) throw Error('Use a display name of up to 100 characters.');
    const details = Object.fromEntries(Object.keys(companyFields).map(key => [key,String(data.get(key) ?? '').trim().replace(/\s+/g,' ')]));
    if (Object.entries(details).some(([key,value]) => value.length > COMPANY_DETAIL_LIMITS[key])) throw Error('Shorten the company details.');
    if (!name && (file?.size || Object.values(details).some(Boolean))) throw Error('Enter the company name to use these details.');
    const logo = !name || data.has('removeLogo') ? '' : file?.size ? await sanitizeLogo(file) : brand?.logo || '';
    await commit({ ...workspace, branding: name ? { name, logo, ...details } : null });
    tell('Company details saved.');
  }, 'Save company details', { icon:'pay', tone:'teal' });
}

function restoreDialog() {
  backupPreview = null;
  dialog('Preview backup restore', `<p class="muted">Restore adds missing months and employee settings. Existing drafts, approved payroll and employee settings take precedence.</p>
    <label class="file-zone"><strong>Choose a PixelCraft Payroll backup</strong><input id="backup-input" type="file" accept=".json,application/json"></label>
    <div id="backup-preview" aria-live="polite"></div>`, async data => {
    if (!backupPreview || !data.has('restoreConfirmed')) throw Error('Review the restore preview and confirm it first.');
    const plan = planBackupRestore(workspace,backupPreview);
    const added = plan.entries.filter(item => item.status === 'add').length;
    if (added || plan.employeesAdded || plan.restoresSettings) await commit(plan.workspace);
    tell(`Restore complete. ${countLabel(added,'month')} and ${countLabel(plan.employeesAdded,'employee setting')} added.`);
  }, 'Restore missing data', { full:true, icon:'shield' });
  modal.querySelector('[type=submit]').disabled = true;
}

async function previewBackup(input) {
  const file = input.files[0], target = document.querySelector('#backup-preview');
  const submit = modal.querySelector('[type=submit]');
  submit.disabled = true;
  backupPreview = null;
  target.textContent = '';
  if (!file) return;
  try {
    if (file.size > MAX_BACKUP_BYTES) throw Error('Choose a backup under 20 MB.');
    const candidate = readBackup(await file.text(),key);
    const logos = new Set([candidate.data.branding?.logo, ...Object.values(candidate.data.months)
      .map(value => value.snapshot?.payslipBranding?.logo)].filter(Boolean));
    for (const logo of logos) (await logoBitmap(logo)).close();
    if (!input.isConnected || input.files[0] !== file || !modal.open) return;
    backupPreview = candidate;
    const plan = planBackupRestore(workspace,candidate);
    const counts = { add:0, unchanged:0, locked:0, conflict:0 };
    const labels = { add:'Will add', unchanged:'Unchanged', locked:'Approved · kept', conflict:'Conflict · kept' };
    const months = plan.entries.map(({ month,status,approved }) => {
      counts[status]++;
      return `<li><div><strong>${monthLabel(month)}</strong><small>${approved ? 'Approved snapshot in backup' : 'Draft in backup'}</small></div>
        ${pill(labels[status],status === 'add' ? 'green' : status === 'conflict' ? 'amber' : 'violet')}</li>`;
    }).join('');
    target.innerHTML = `<div class="import-counts"><strong>${counts.add} to add · ${counts.unchanged} unchanged · ${counts.locked} locked · ${counts.conflict} conflicting</strong>
      <small>${plan.employeesAdded} employee settings to add · ${plan.employeeConflicts} existing employee settings kept</small>
      <small>${plan.restoresSettings ? 'Backup company settings will be restored.' : 'Current company settings will be kept.'}</small></div>
      ${months ? `<ul class="review-list import-months" aria-label="Backup payroll months">${months}</ul>` : ''}
      ${check('restoreConfirmed','I reviewed the preview and want to restore the missing data.')}`;
    submit.disabled = false;
  } catch (error) {
    if (input.isConnected && input.files[0] === file && modal.open) target.innerHTML = `<p class="form-error" role="alert">${esc(error.message)}</p>`;
  }
}

function payrollDesk() {
  return `<svg class="hero-desk" viewBox="0 0 408 258" aria-hidden="true">
    <defs>
      <linearGradient id="desk-halo" x1="0" y1="0" x2="1" y2="1" gradientUnits="objectBoundingBox">
        <stop stop-color="#f9f5ff"/><stop offset="1" stop-color="#d9ccff"/>
      </linearGradient>
      <linearGradient id="desk-top" x2="1" y2=".7">
        <stop stop-color="#ffe5d8"/><stop offset="1" stop-color="#ffd0bc"/>
      </linearGradient>
    </defs>
    <path d="M57 193c1-62 45-126 113-143 33-9 66 0 91-1 29-1 43-17 75 1 44 26 55 100 26 142-23 34-75 39-126 38H104c-30 0-48-11-47-37Z" fill="url(#desk-halo)"/>
    <circle cx="298" cy="97" r="69" fill="none" stroke="#f5f1ff" stroke-width="2"/>
    <circle cx="298" cy="97" r="83" fill="none" stroke="#f5f1ff" stroke-width="2" stroke-dasharray="3 7"/>
    <ellipse cx="224" cy="229" rx="155" ry="10" fill="#ad97e2" opacity=".22"/>
    <path d="M89 223v-64m203 64v-65m38 65v-67" stroke="#6a53b0" stroke-width="6" stroke-linecap="round"/>
    <path d="M136 216c-13-8-16-23-16-39v-39h57v78z" fill="#8567e2"/>
    <path d="M145 216v13m34-13v13m-41-10h49" fill="none" stroke="#523b91" stroke-width="4" stroke-linecap="round"/>
    <path d="M194 84c-10-11-31-12-42-2-15 14-10 39-21 50-4 5 1 14 15 16h51c7-11 4-26 0-39-2-9 1-18-3-25Z" fill="#36215b"/>
    <path d="M135 151c5-16 20-22 36-22 17 1 32 8 39 24l12 31h-94Z" fill="#598bb0"/>
    <path d="M133 158c6-12 16-17 25-17l12 14 13-14c13 1 20 10 26 22l5 21h-82Z" fill="#6ab7b3"/>
    <path d="M159 116h19l3 19c-5 6-13 8-22 0Z" fill="#d48c71"/>
    <path d="M155 99c3-7 12-13 22-11l12 6v18c0 14-8 22-19 22-10-1-15-8-16-18-8-3-9-12 1-13Z" fill="#f4af92"/>
    <path d="M152 102c1-13 11-22 22-21 10 1 17 8 17 17-11 2-21-3-24-8-2 8-7 12-15 12Z" fill="#36215b"/>
    <path d="M178 108h.1m8-1h.1" stroke="#4e2d48" stroke-width="2.4" stroke-linecap="round"/>
    <path d="M178 118c2 1 4 1 6-1" fill="none" stroke="#ab5853" stroke-width="1.2" stroke-linecap="round"/>
    <path d="M155 153c7 1 12 7 12 14l3 13h36l12 7h-66c-6-1-10-4-11-10l-3-12Z" fill="#f4af92"/>
    <rect x="66" y="177" width="281" height="14" rx="7" fill="url(#desk-top)"/>
    <path d="M78 190h255" stroke="#ba81ae" stroke-width="2" stroke-linecap="round" opacity=".45"/>
    <path d="M203 171l13-47a5 5 0 0 1 5-4h58a4 4 0 0 1 4 5l-11 45Z" fill="#6752bf"/>
    <path d="M203 170h70l-3 7h-88c-3 0-4-5 0-5Z" fill="#8b73df"/>
    <path d="m241 146 4 5 8-9" fill="none" stroke="#e9e1fd" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M307 154h15l-3 23h-9Z" fill="#b783eb"/>
    <path d="M315 155c0-16-3-22-8-28 10 0 12 6 12 15 2-12 6-16 13-18-1 9-4 15-11 20m-8 5c-7-2-11-7-11-12 7 0 11 4 11 12Z" fill="#56a89a"/>
    <g class="hero-float">
      <rect x="255" y="35" width="88" height="68" rx="12" fill="#b099e8" opacity=".25" transform="translate(3 5)"/>
      <rect x="255" y="35" width="88" height="68" rx="12" fill="#fffaff"/>
      <path d="M255 47a12 12 0 0 1 12-12h64a12 12 0 0 1 12 12v8h-88Z" fill="#8870ea"/>
      <path d="M270 32v10m58-10v10" stroke="#593da9" stroke-width="3" stroke-linecap="round"/>
      <path d="M270 66h9m12 0h9m12 0h11m-53 12h9m12 0h9m-30 12h9m12 0h9" stroke="#c3b2ef" stroke-width="4" stroke-linecap="round"/>
      <rect x="309" y="75" width="17" height="17" rx="5" fill="#d5f2e8"/>
      <path d="m313 83 3 3 5-6" fill="none" stroke="#2b806d" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
    </g>
    <path d="M98 67v14m-7-7h14m252 37v12m-6-6h12" stroke="#fff" stroke-width="2.5" stroke-linecap="round"/>
    <circle cx="121" cy="94" r="4" fill="#f3a789"/><circle cx="358" cy="79" r="3.5" fill="#76c5b7"/><circle cx="217" cy="45" r="3" fill="#a48ae8"/>
    <path d="M77 137h17m-13 6h9m-5-12h12" stroke="#a489df" stroke-width="2" stroke-linecap="round"/>
  </svg>`;
}

const netTotal = data => data?.people.some(person => person.pay) ?
  data.people.reduce((sum, person) => sum + (person.pay?.net || 0), 0) : null;

function employeeStatus(person) {
  if (person.identityPending || person.paymentException || person.days.some(day => day.exception)) return 'Review';
  return person.pay && !person.epfAllowancePending ? 'Ready' : 'Setup';
}

function chartLegend(label, type) {
  return `<span class="chart-key"><i class="chart-swatch ${type}"></i>${label}</span>`;
}

function payrollHistory(currentData) {
  return Object.entries(workspace.months).sort(([a],[b]) => a.localeCompare(b)).map(([month, value]) => {
    const data = month === workspace.selected ? currentData : calculate(value, value.roster);
    const { employees, punches } = coverage(value.batch);
    return { month, approved: !!value.snapshot, net: netTotal(data), employees, punches, unresolved: data.unresolved };
  });
}

function sparkline(history, key) {
  const values = history.map(point => point[key]);
  const known = values.filter(value => value !== null);
  if (known.length < 2) return '';
  const min = Math.min(...known), max = Math.max(...known);
  const path = values.map((value, index) => {
    if (value === null) return '';
    const command = index && values[index - 1] !== null ? 'L' : 'M';
    const y = max === min ? 11 : 20 - (value - min) * 17 / (max - min);
    return `${command}${2 + 58 * index / (values.length - 1)} ${y}`;
  }).join('');
  return `<svg class="dash-spark" viewBox="0 0 62 24" aria-hidden="true"><path d="${path}"/></svg>`;
}

function payrollTrend(points) {
  const latest = points.findLast(point => point.net !== null);
  if (!latest) return '<div class="chart-empty"><span aria-hidden="true">▥</span><p>Net pay appears after employee salaries are set up.</p></div>';
  const max = Math.max(1, ...points.map(point => point.net ?? 0));
  const scale = 266 / points.length, width = Math.min(24, scale * .64), start = 42, baseline = 104, height = 82;
  const labels = new Set([0, Math.floor((points.length - 1) / 2), points.length - 1]);
  return `<div class="trend-summary"><strong>LKR ${money(latest.net)}</strong><small>${monthLabel(latest.month)} · ${latest.approved ? 'Approved' : 'Draft'}</small></div>
    <div class="trend-plot"><svg class="trend-chart" viewBox="0 0 316 126" role="group" aria-label="Monthly net pay bars in LKR">
      <defs>
        <linearGradient id="trend-draft" x2="0" y2="1"><stop stop-color="#a085ff"/><stop offset="1" stop-color="#dfd3ff"/></linearGradient>
        <linearGradient id="trend-approved" x2="0" y2="1"><stop stop-color="#5532e0"/><stop offset="1" stop-color="#8f6af4"/></linearGradient>
      </defs>
      ${[1,.5,0].map(fraction => {
        const y = baseline - height * fraction;
        return `<path class="chart-gridline" d="M${start} ${y}H307"/><text x="0" y="${y + 3}">${compactAmount.format(max * fraction / 100)}</text>`;
      }).join('')}
      ${points.map((point, index) => {
        const x = start + scale * (index + .5);
        const h = point.net === null ? 0 : Math.max(2, height * point.net / max);
        const labelX = points.length === 1 ? x : Math.min(287, Math.max(52, x));
        const tip = `${monthLabel(point.month)} · ${point.approved ? 'Approved' : 'Draft'} · LKR ${money(point.net)}`;
        return `${h ? `<g class="trend-point" tabindex="0" role="img" aria-label="${esc(tip)}" data-chart-tip="${esc(tip)}">
          <rect class="trend-bar" fill="url(#trend-${point.approved ? 'approved' : 'draft'})" x="${x - width / 2}" y="${baseline - h}" width="${width}" height="${h}" rx="${Math.min(5, width / 2)}"/>
          <rect x="${x - scale / 2}" y="20" width="${scale}" height="86" fill="transparent"/></g>` : ''}
          ${labels.has(index) ? `<text x="${labelX}" y="120" text-anchor="middle">${shortMonth.format(new Date(point.month + '-01T00:00:00Z'))}</text>` : ''}`;
      }).join('')}
    </svg><p class="trend-tip" aria-hidden="true" hidden></p></div>
    <div class="chart-footer"><div class="chart-legend">${chartLegend('Draft','chart-draft')}${chartLegend('Approved','chart-approved')}</div>
    <details class="trend-values"><summary>Month values</summary><ul>${points.map(point => `<li><span>${monthLabel(point.month)} · ${point.approved ? 'Approved' : 'Draft'}</span><strong>${point.net === null ? 'No calculated pay' : 'LKR ' + money(point.net)}</strong></li>`).join('')}</ul></details></div>`;
}

function payrollReadiness(data) {
  if (!data?.people.length) return '<div class="chart-empty"><span aria-hidden="true">◔</span><p>Import attendance to see employee readiness.</p></div>';
  const total = data.people.length;
  const ready = data.people.filter(person => employeeStatus(person) === 'Ready').length;
  const percent = Math.round(100 * ready / total);
  return `<div class="readiness-plot"><svg viewBox="0 0 130 79" aria-hidden="true">
    <defs><linearGradient id="gauge-fill" x2="1" y2="0"><stop stop-color="#9571ff"/><stop offset="1" stop-color="#472ac4"/></linearGradient></defs>
    <path class="gauge-track" d="M13 69A52 52 0 0 1 117 69" fill="none" stroke-width="13" stroke-linecap="round"/>
    ${ready ? `<path class="gauge-ready" d="M13 69A52 52 0 0 1 117 69" pathLength="100" fill="none" stroke="url(#gauge-fill)"
      stroke-width="13" stroke-linecap="round" stroke-dasharray="${100 * ready / total} 100"/>` : ''}
    </svg><div class="donut-value"><strong>${percent}%</strong><small>Ready</small></div></div>
    <div class="chart-legend readiness-legend">${chartLegend('Ready · ' + ready,'chart-ready')}${chartLegend('Review or setup · ' + (total - ready),'chart-attention')}</div>`;
}

function payrollHours(data) {
  const entries = [['Regular','regular'],['Overtime','ot'],['Double OT','double']].map(([label,key]) =>
    ({ label, key, minutes: data?.people.reduce((sum, person) => sum + person.counts[key], 0) || 0 }));
  const total = entries.reduce((sum, item) => sum + item.minutes, 0);
  if (!total) return '<div class="chart-empty"><span aria-hidden="true">◫</span><p>Regular and overtime hours appear once attendance is calculated.</p></div>';
  let left = 0;
  return `<div class="hours-summary"><strong>${hours(total)}</strong><small>Total counted time</small></div>
    <svg class="hours-chart" viewBox="0 0 300 13" preserveAspectRatio="none" aria-hidden="true">
      <defs><pattern id="hour-stripes" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(35)"><path d="M0 0V6" stroke="#fff" stroke-opacity=".32" stroke-width="2"/></pattern></defs>
      ${entries.map(({ key, minutes }) => {
        const width = 300 * minutes / total, x = left;
        left += width;
        return minutes ? `<rect class="hours-segment chart-${key}" x="${x}" y="0" width="${width}" height="13"/>` : '';
      }).join('')}
      <rect x="0" y="0" width="300" height="13" fill="url(#hour-stripes)"/>
    </svg>
    <ul class="hours-list">${entries.map(item => `<li>${chartLegend(item.label,'chart-' + item.key)}<strong>${hours(item.minutes)}</strong></li>`).join('')}</ul>`;
}

function run(data) {
  const active = draft();
  const imported = active && coverage(active.batch);
  const history = payrollHistory(data);
  const stats = [
    ['Employees', data?.people.length, 'Unique named job IDs', 'employees','sky','employees'],
    ['Punches', imported?.punches, imported ? imported.days + ' calendar days covered' : 'Unique attendance records', 'punches','aqua','punches'],
    ['Needs review', data?.unresolved, 'Open payroll exceptions', 'review','peach','unresolved'],
    ['Net before tax', money(netTotal(data)), active?.snapshot ? 'Approved total · LKR' :
      active ? 'Configured salaries · LKR' : 'Monthly payroll · LKR', 'pay','iris','net'],
  ];
  return `<section class="dashboard-top" aria-label="Payroll overview and monthly metrics">
    <div class="dashboard-hero"><div class="hero-copy">
      <p class="hero-period">${dashIcon('calendar')} ${active ? monthLabel(workspace.selected) : 'Monthly payroll'}</p>
      <h1>Payroll <span class="overview-emphasis">overview</span></h1>
      <p class="hero-description">${sampleOnly ? active?.snapshot ? 'Explore how an approved month appears in the register and on individual payslips.' :
        'Follow this draft from attendance exceptions to an employee payslip.' :
        active ? 'Review attendance, overtime and pay for this month.' : 'Import your attendance CSV to prepare your first payroll month.'}</p>
      <div class="hero-actions">${sampleOnly ? btn(active?.snapshot ? 'View employee payroll' : 'Review exceptions',active?.snapshot ? 'payroll-jump' : 'review-section','primary hero-action') +
        btn('How imports work','sample-import','secondary hero-manual') : btn(dashIcon('upload') + 'Import attendance','import','primary hero-action') +
        btn('Record punch','manual-punch','secondary hero-manual')}</div>
    </div>${payrollDesk()}<div class="pc-hero-art workspace-dark" aria-hidden="true"><span class="pc-orbit pc-orbit-a"></span><span class="pc-orbit pc-orbit-b"></span><span class="pc-orbit pc-orbit-c"></span><div>${pixelCraftMark}</div></div></div>
    <div class="dashboard-metrics">${stats.map(([label,value,hint,icon,color,trendKey]) =>
    `<article class="dash-metric ${color}"><div class="metric-top"><span class="dash-metric-icon">${dashIcon(icon)}</span>${sparkline(history, trendKey)}</div><h2>${label}</h2>
      <strong>${typeof value === 'number' ? value.toLocaleString('en-LK') : (value ?? '—')}</strong><small>${hint}</small></article>`).join('')}</div>
    </section>
    <section class="dashboard-analytics" aria-label="Payroll analytics">
      <article class="analytics-card"><h2>Hours breakdown</h2><p>Regular time and overtime for this month</p>${payrollHours(data)}</article>
      <article class="analytics-card"><h2>Employee readiness</h2><p>Review and salary setup for this month</p>${payrollReadiness(data)}</article>
      <article class="analytics-card"><h2>Payroll trend</h2><p>Net before tax across imported months</p>${payrollTrend(history)}</article>
    </section>` + (active ? monthContent(data, imported) : `<section class="panel empty employee-panel">
      <div class="empty-icon">${dashIcon('upload')}</div><h2>Start with an attendance CSV</h2>
      <p>Import a month to manage employee pay and export results.</p>
      ${sharedMode ? '<p>Use synthetic records in the shared test workspace.</p>' :
        '<button class="text-button" data-action="switch">Explore the demo with sample data <span aria-hidden="true">→</span></button>'}</section>`);
}

function payrollSteps(data, active) {
  const steps = [
    [sampleOnly ? 'Inspect attendance import' : 'Import attendance', monthLabel(workspace.selected), sampleOnly ? 'sample-import' : 'import', true],
    [sampleOnly ? 'View employee roster' : 'Set up employees', 'Salary, shift and allowance', 'roster', !data.missing && !data.pendingEPFAllowances && data.people.length],
    ['Review and approve', active?.snapshot ? 'Payroll approved' : 'Check rules and exceptions', 'review-section', !!active?.snapshot],
  ];
  return `<section class="workflow" aria-label="Payroll steps">${steps.map(([label, hint, action, complete], i) =>
    `<button class="step" data-action="${action}"><span class="step-marker ${complete ? 'done' : ''}">${complete ? '✓' : i + 1}</span><span><strong>${label}</strong><small>${hint}</small></span>${dashIcon('arrow')}</button>`).join('')}</section>`;
}

function monthContent(data, imported) {
  const active = draft();
  const status = active.snapshot ? pill('Approved','green') : pill('Draft','violet');
  const table = data.people.length ? `<div class="table-wrap"><table class="responsive"><thead><tr><th>Employee</th><th>Regular</th><th>OT</th><th>Double OT</th><th>Net before tax</th><th>Review</th></tr></thead><tbody>
    ${data.people.map(person => {
      const state = employeeStatus(person);
      return `<tr data-employee="${esc([person.id, person.name, ...person.names].join(' ').toLocaleLowerCase())}"><td class="employee-cell" data-label="Employee"><button class="table-person" data-action="detail" ${rawId(person.id)}><span class="avatar">${esc(person.name.slice(0,1).toUpperCase())}</span><span><strong>${esc(person.name)}</strong><small>Job ID ${esc(person.id)}</small></span></button></td>
      <td class="row-hours" data-label="Regular">${hours(person.counts.regular)}</td><td class="row-hours" data-label="OT">${hours(person.counts.ot)}</td><td class="row-hours" data-label="Double OT">${hours(person.counts.double)}</td>
      <td data-label="Net before tax" class="amount">${money(person.pay?.net)}</td><td class="row-status" data-label="Review">${pill(state, { Review:'amber', Ready:'green', Setup:'violet' }[state])}</td></tr>`;
    }).join('')}</tbody></table></div>
      <p class="panel-body muted" id="employee-no-match" hidden>No employees match your search.</p>`
    : surfaceEmpty('No named punches this month','Import attendance with employee names and job IDs to calculate payroll.','employees');
  const reviewList = data.issues.length ? `<section id="import-exceptions" tabindex="-1" class="panel workflow-surface"><div class="panel-head">${sectionTitle('Import exceptions','Review records that could not be matched or used as punches.','review','amber')}</div>
    <ul class="review-list exception-list">${data.issues.map(issue => `<li><div><div class="inline"><strong>Record ${issue.record} · ${esc(issue.reason)}</strong>${issue.resolution ? pill('Excluded','violet') : pill('Needs review','amber')}</div>
      <small>${[issue.name, issue.id && ('Job ID ' + issue.id), issue.date, issue.time].filter(Boolean).map(esc).join(' · ')}</small>
      ${issue.resolution ? `<small>Excluded · ${esc(issue.resolution)}</small>` : ''}</div>
      ${sampleOnly ? btn('Inspect record','sample-issue','secondary','data-index="' + issue.index + '"') :
        active.snapshot ? '' : btn(issue.resolution ? 'Edit reason' : 'Review', 'issue', 'secondary', 'data-index="' + issue.index + '"')}</li>`).join('')}</ul></section>` : '';
  const policyText = data.rulesConfirmed ? 'Pay rules confirmed' : 'Confirm the month’s pay rules';
  return epfWarning(active) + `<section id="employee-payroll" tabindex="-1" class="panel employee-panel"><div class="panel-head"><div><div class="inline"><h2>Employee payroll</h2>${status}</div>
    <p>${imported.excluded} blank or NULL name rows excluded · ${imported.duplicates} repeated punches removed</p></div>
    <div class="employee-tools">${data.people.length ? `<label class="employee-search">${dashIcon('search')}<span class="sr-only">Search employees by name or job ID</span>
      <input type="search" id="employee-search" placeholder="Search name or job ID" autocomplete="off"></label><p id="employee-search-status" class="sr-only" role="status"></p>` : ''}
    ${btn(dashIcon('download') + 'Export payroll CSV','export','secondary', data.people.length ? 'title="Export all employees in this month"' : 'disabled')}
    ${btn('Bulk payslips','batch-payslips','secondary',data.people.length ? '' : 'disabled')}</div></div>${table}</section>
    ${payrollSteps(data,active)}${reviewList}<section id="review-section" tabindex="-1" class="panel approval approval-surface ${active.snapshot ? 'tone-teal' : 'tone-indigo'}">
      ${sectionTitle(active.snapshot ? 'Payroll approved' : 'Monthly approval', active.snapshot ? 'Approved on ' + new Date(active.snapshot.approvedAt).toLocaleDateString('en-LK', { timeZone: 'Asia/Colombo', dateStyle: 'long' }) :
      `${data.unresolved} unresolved · ${data.missing} missing salary setups${data.pendingEPFAllowances ? ' · ' + data.pendingEPFAllowances + ' EPF allowance setups pending' : ''} · ${policyText}`, 'shield', active.snapshot ? 'teal' : 'indigo')}
      <div class="heading-actions">${active.snapshot ? '' : btn('Pay rules','policy') +
        (sharedAccount?.role === 'payroll' ? pill('Owner approval required','violet') :
          btn('Approve month','approve','primary', data.ready ? '' : 'disabled'))}</div>
    </section>`;
}

function roster(data) {
  const active = draft();
  const people = data?.people || [];
  return heading(sampleOnly ? 'Employee roster' : 'Employee setup', sampleOnly ? 'Open an employee to see pay, shifts, and attendance for this month.' :
    'Set monthly salary, recurring allowances and shift overrides by job ID.') +
    `<section class="panel workflow-surface"><div class="panel-head">${sectionTitle(active ? monthLabel(workspace.selected) : 'Employees',
      active?.snapshot ? 'Approved employee settings are locked.' : sampleOnly ? 'Sample employee pay and shift settings.' : 'Saved settings carry forward to new months.', 'employees','teal')}</div>` +
    (people.length ? `<ul class="roster-list">${people.map(p => `<li class="roster-card tone-teal">
      <div class="roster-identity"><span class="avatar">${esc(p.name.slice(0,1).toUpperCase())}</span><div><strong>${esc(p.name)}</strong><small>Job ID ${esc(p.id)}</small></div>
      ${active.snapshot ? pill('Read-only','green') : !p.person ? pill('Salary required','amber') :
        p.epfAllowancePending ? pill('EPF allowance pending','amber') : pill('Salary saved','green')}</div>
      <div class="roster-facts"><div><small>Basic salary</small><strong>${p.person ? 'LKR ' + money(p.person.basic) + ' basic monthly' : '—'}</strong></div>
        <div><small>Shift · Break</small><strong>${p.shift.start}–${p.shift.end} · ${p.shift.break} min</strong></div></div>
      <div class="roster-actions">${active.snapshot || sampleOnly ? btn('View payroll','detail','secondary',rawId(p.id)) :
        btn(p.person ? 'Edit employee' : 'Set up employee','employee',p.person ? 'secondary' : 'primary',rawId(p.id))}</div></li>`).join('')}</ul>`
    : surfaceEmpty('No employees in this workspace yet','Import attendance with named job IDs to set up the roster.','employees',
      btn(dashIcon('upload') + 'Import attendance','import','primary'),'teal')) + '</section>';
}

function history() {
  const months = Object.entries(workspace.months).sort(([a],[b]) => a.localeCompare(b));
  return heading('Payroll history','Open saved drafts and approved payroll snapshots.', btn(dashIcon('overview') + 'Payroll reports','reports')) +
    `<section class="panel workflow-surface"><div class="panel-head">${sectionTitle('Saved months','View imported periods in calendar order.','history')}</div>` +
    (months.length ? `<ul class="review-list history-list">${months.map(([month,value]) => `<li><div class="history-period"><span class="surface-icon tone-indigo">${dashIcon('calendar')}</span>
      <div><div class="inline"><strong>${monthLabel(month)}</strong>${value.snapshot ? pill('Approved','green') : pill('Draft','violet')}</div>
      <small>${countLabel(coverage(value.batch).employees,'named employee')}${legacyApprovedEPF(value) ? ' · Legacy EPF basis' : ''}</small></div></div>
      ${btn('Open month ' + dashIcon('arrow'),'open-month','secondary',`data-month="${month}" aria-label="Open ${monthLabel(month)}"`)}</li>`).join('')}</ul>` :
      surfaceEmpty('No saved months yet','Imported payroll months will appear here.','history', btn('Import attendance','import','primary'))) + '</section>';
}

function reports() {
  const months = Object.keys(workspace.months).sort();
  const items = sharedMode ? sharedReport : payrollRegister(workspace,reportFrom,reportTo);
  const choices = months.map(month => [month,monthLabel(month)]);
  const range = months.length ? `<div class="report-range">
    ${select('From month','reportFrom',[['','First month'],...choices],reportFrom)}
    ${select('Through month','reportTo',[['','Last month'],...choices],reportTo)}</div>` : '';
  const periods = items.map(item => `<article class="report-period tone-indigo"><div class="inline"><h3>${monthLabel(item.month)}</h3>
    ${pill(item.approved ? 'Approved' : 'Draft',item.approved ? 'green' : 'violet')}</div>
    <small>${item.calculated} of ${item.people.length} with calculated pay${item.unresolved ? ' · ' + item.unresolved + ' unresolved' : ''}</small>
    <dl><div><dt>Gross earnings</dt><dd>${money(item.totals.gross)}</dd></div><div><dt>Employee EPF</dt><dd>${money(item.totals.epf)}</dd></div>
    <div><dt>Net before tax</dt><dd>${money(item.totals.net)}</dd></div><div><dt>Regular / OT / double OT</dt>
    <dd>${hours(item.totals.regular ?? 0)} / ${hours(item.totals.ot ?? 0)} / ${hours(item.totals.double ?? 0)}</dd></div></dl></article>`).join('');
  const overtime = items.flatMap(item => item.people.map(person => `<tr><td data-label="Employee"><strong>${esc(person.name)}</strong><small>Job ID ${esc(person.id)}</small></td>
    <td data-label="Period">${monthLabel(item.month)}<small>${item.approved ? 'Approved' : 'Draft'}</small></td>
    <td data-label="Regular">${hours(person.regular)}</td><td data-label="OT">${hours(person.ot)}</td><td data-label="Double OT">${hours(person.double)}</td>
    <td data-label="OT pay (LKR)">${money(person.overtime)}</td><td data-label="Double OT pay (LKR)">${money(person.doubleOvertime)}</td></tr>`)).join('');
  return heading('Payroll reports','Compare monthly earnings and overtime across imported periods.') +
    `<section class="panel workflow-surface"><div class="panel-head">${sectionTitle('Monthly register','LKR totals include employees with calculated pay.','pay','teal')}
      <div class="heading-actions">${range}${btn('Export register CSV','export-register','secondary',items.length ? '' : 'disabled')}</div></div>
      ${periods ? `<div class="report-periods">${periods}</div>` :
        surfaceEmpty('No payroll months in this range','Import attendance or choose a wider range.','calendar')}</section>
    <section class="panel workflow-surface"><div class="panel-head">${sectionTitle('Employee overtime','Regular, overtime and double overtime by employee and month.','punches','violet')}
      ${btn('Export overtime CSV','export-ot','secondary',overtime ? '' : 'disabled')}</div>
      ${overtime ? `<div class="table-wrap"><table class="responsive"><thead><tr><th>Employee</th><th>Period</th><th>Regular</th><th>OT</th>
        <th>Double OT</th><th>OT pay (LKR)</th><th>Double OT pay (LKR)</th></tr></thead><tbody>${overtime}</tbody></table></div>` :
        '<p class="panel-body muted">Overtime appears after attendance is recorded.</p>'}</section>`;
}

function rules() {
  const active = draft();
  const p = active?.snapshot ? active.snapshot.policy || active.policy :
    effectivePolicy(active?.policy || workspace.policy, active?.rulesConfirmed);
  const confirmed = active?.rulesConfirmed && (active.snapshot || !requiresEPFBasisReview(p));
  const epfLabel = legacyApprovedEPF(active) ? 'Legacy gross basis' :
    p.epfBasis === 'basic' ? 'Basic pay only' : 'Basic + eligible allowances';
  const groups = [
    ['Schedule','calendar','teal',[['Default shift',p.shift.start + '–' + p.shift.end],['Unpaid break',p.shift.break + ' min'],['Workdays',p.shift.days.map(d => week[d]).join(', ')]]],
    ['Punches','punches','indigo',[['Automatic IN/OUT detection',p.infer ? 'Enabled for aligned daytime shifts' : 'Disabled'],
      ['Start punch repeat window',p.repeatStart == null ? '—' : p.repeatStart + ' min']]],
    ['Overtime','rules','violet',[['OT / double OT',p.ot / 100 + '× / ' + p.double / 100 + '×'],['Rate divisor',p.divisor + ' days × ' + hours(p.standard)]]],
    ['EPF and ETF','pay','amber',[['EPF earnings basis',epfLabel],['EPF employee / employer',p.epfEmployee / 100 + '% / ' + p.epfEmployer / 100 + '%'],['ETF employer',p.etfEmployer / 100 + '%']]],
  ];
  if (p.groMarket) groups.unshift(['GRO Market','rules','violet',[
    ['Mon–Fri and Sunday','8h work + 1h meal before OT'],['Saturday','4h work + 1h meal before OT · extra 3h at 1.5× on completion'],
    ['Poya dates',p.holidays.join(', ') || (active ? 'Enter dates in Edit pay rules' : 'Filled automatically for each month')],
    ['Paid leave','4 days per month'],['Attendance allowance','LKR 10,000 per 26 worked dates, prorated'],
    ['EPF and ETF','Basic salary only'],
  ]]);
  return heading('Pay rules', active ? `Review the rules for ${monthLabel(workspace.selected)}.` : 'Set the organization defaults used when creating a month.',
    btn(dashIcon('rules') + 'Workspace settings','settings')) +
    epfWarning(active) + `<section class="panel workflow-surface"><div class="panel-head">${sectionTitle(active ? 'Month policy' : 'Organization policy',
      active?.snapshot ? 'Policy saved with the approved snapshot.' : active ? 'Save this month’s settings as future defaults when needed.' :
        'Confirm the policy in each imported month before approval.', 'rules','violet')}
    <div class="heading-actions">${active ? pill(active.snapshot ? 'Locked' : confirmed ? 'Confirmed' : 'Awaiting confirmation',
      confirmed || active.snapshot ? 'green' : 'amber') : ''}${active?.snapshot ? '' : btn('Edit pay rules','edit-rules','secondary')}</div></div>
    <div class="policy-groups">${groups.map(([title,icon,tone,lines]) => `<section class="policy-group tone-${tone}"><h3><span class="surface-icon">${dashIcon(icon)}</span>${title}</h3>
      <dl>${lines.map(([label,value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl></section>`).join('')}</div>
    ${active && !active.snapshot && !confirmed ? `<div class="panel-foot policy-action">${btn('Review and confirm rules','confirm-rules','primary')}</div>` : ''}
    </section><section class="panel panel-body workflow-surface policy-note">${sectionTitle('Attendance and pay treatment','','punches','indigo')}<p class="muted">Automatic detection uses the first and last usable punches inside the configured daytime shift window. A close repeat at the start can be ignored. Event and card codes supply no direction. Overnight shifts and incomplete or ambiguous punch records require review.</p>
    <p class="muted">Basic and allowances are monthly amounts. Attendance determines regular and overtime minutes. Dates with no punches do not create leave or salary deductions. Payslips show net before tax.</p></section>`;
}

function attendanceList(p, active) {
  const rows = p.days.map(day => {
    const status = day.exception ? pill('Incomplete · ' + day.exception,'amber') :
      day.leave ? pill(LEAVE_TYPES[day.leave.kind],'violet') :
      day.review?.skip || day.punches.length && day.punches.every(punch => punch.voidReason) ? pill('Excluded') :
      pill(day.interval?.source || '', 'green');
    return `<tr><td data-label="Work date"><strong>${day.date}</strong></td>
      <td data-label="Punches / review"><span>${day.punches.length ? day.punches.map(punch => punch.time + (punch.direction ? ' ' + punch.direction : '')).join(' · ') : 'No imported punches'}</span>
        ${day.ignoredRepeats?.length ? `<small>Ignored start repeat${day.ignoredRepeats.length === 1 ? '' : 's'} · ${day.ignoredRepeats.map(punch => punch.time + (punch.direction ? ' ' + punch.direction : '')).join(' · ')}</small>` : ''}
        ${day.interval ? `<small>${day.interval.source === 'Two-punch inference' ? 'Detected ' : ''}IN ${timeText(day.interval.start)} · OUT ${timeText(day.interval.end)} · ${day.interval.break} min break</small>` : ''}
        ${day.review?.reason ? `<small>${esc(day.review.reason)}</small>` : ''}</td>
      <td data-label="Worked / regular / OT / double">${day.worked == null ? '—' : hours(day.worked)} / ${hours(day.counts.regular)} / ${hours(day.counts.ot)} / ${hours(day.counts.double)}</td>
      <td data-label="Status">${status} ${active.snapshot ? '' : sampleOnly ? day.exception ? btn('Review options','sample-day','quiet') : '' :
        btn(day.review ? 'Edit review' : 'Review', 'day', 'quiet', `${rawId(p.id)} data-date="${day.date}"`)}</td></tr>`;
  }).join('');
  return rows ? `<div class="table-wrap attendance-list"><table class="responsive"><thead><tr><th>Work date</th><th>Punches / applied time</th><th>Worked / regular / OT / double</th><th>Review</th></tr></thead><tbody>${rows}</tbody></table></div>` :
    surfaceEmpty('No recorded dates','The calendar shows every date in the selected month.','calendar');
}

const attendanceStates = {
  worked: { label: 'Worked', short: 'Worked', mark: '✓' },
  review: { label: 'Needs review', short: 'Review', mark: '!' },
  blank: { label: 'No record', short: 'No record', mark: '–' },
  excluded: { label: 'Excluded', short: 'Excluded', mark: '×' },
  upcoming: { label: 'Upcoming', short: 'Upcoming', mark: '·' },
  paid: { label: 'Paid leave', short: 'Paid leave', mark: 'L' },
  unpaid: { label: 'Unpaid leave', short: 'Unpaid', mark: 'L' },
  nopay: { label: 'No-pay', short: 'No-pay', mark: '−' },
  holiday: { label: 'Holiday', short: 'Holiday', mark: 'H' },
};

function todayInColombo() {
  const parts = Object.fromEntries(colomboDateFormat.formatToParts(new Date()).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function statusForDate(person, day, date, today, holidays) {
  if (day?.exception) return 'review';
  if (day?.leave) return day.leave.kind;
  if (day?.review?.skip) return 'excluded';
  if (day?.punches.length && day.punches.every(punch => punch.voidReason)) return 'excluded';
  if (day) return day.interval && !person.identityPending ? 'worked' : 'review';
  return date > today ? 'upcoming' : holidays.includes(date) ? 'holiday' : 'blank';
}

function calendarMonth(person, month) {
  const first = new Date(month + '-01T00:00:00Z');
  const offset = (first.getUTCDay() + 6) % 7;
  const next = new Date(first);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const days = (next - first) / 86400000;
  const today = todayInColombo();
  const observed = new Map(person.days.map(day => [day.date, day]));
  const counts = Object.fromEntries(Object.keys(attendanceStates).map(state => [state,0]));
  const active = draft();
  const policy = active.snapshot?.policy || active.policy;
  const holidays = policy.holidays;
  const dates = Array.from({ length: days }, (_, index) => {
    const date = month + '-' + String(index + 1).padStart(2,'0');
    const record = observed.get(date);
    const state = statusForDate(person, record, date, today, holidays);
    counts[state]++;
    return { date, day: index + 1, record, state, poya:policy.groMarket && holidays.includes(date), today: date === today };
  });
  return { offset, dates, counts };
}

function attendanceDayContent(person, cell, active) {
  const { date, record, state } = cell;
  const interval = state === 'worked' ? record.interval : null;
  const counts = interval ? record.counts : null;
  const worked = interval ? record.worked ?? Math.floor((interval.end - interval.start) / 60) - interval.break : null;
  const counted = counts ? counts.regular + counts.ot + counts.double : null;
  const formats = {
    review: record?.exception || 'Confirm the employee identity before using these punches for pay.',
    excluded: record?.review?.reason || 'Manual punches were voided.',
    blank: 'There are no punches or attendance decisions for this date.',
    upcoming: 'There are no records for this upcoming date.',
    paid: 'Paid leave recorded for this date.',
    unpaid: 'Unpaid leave recorded for this date.',
    nopay: 'No-pay recorded for this date.',
    holiday: 'Holiday configured for this payroll month.',
  };
  const action = state === 'review' && person.identityPending && !record?.exception ?
    btn('Review employee identity','identity','primary',rawId(person.id)) :
    btn(record?.review ? 'Edit review' : record ? 'Review attendance' : 'Add reviewed hours',
      'day', 'primary', `${rawId(person.id)} data-date="${date}"`);
  const recorded = record?.punches || [];
  const manual = Object.hasOwn(active.manualPunches || {},person.id) ? active.manualPunches[person.id].dates[date] || [] : [];
  return `<header class="attendance-day-head"><h3 id="attendance-day-title">${attendanceDateFormat.format(new Date(date + 'T00:00:00Z'))}</h3>
    <span class="calendar-status is-${state}"><span aria-hidden="true">${attendanceStates[state].mark}</span> ${attendanceStates[state].label}</span></header>
    ${interval ? `<p class="attendance-note">${esc(interval.source)} · ${interval.break} min unpaid break</p>
      <dl class="attendance-times"><div><dt>IN</dt><dd>${timeText(interval.start)}</dd></div><div><dt>OUT</dt><dd>${timeText(interval.end)}</dd></div></dl>
      <dl class="attendance-totals">${[['Worked time',worked],['Counted for pay',counted],['Regular',counts.regular],['Overtime',counts.ot],['Double OT',counts.double]]
        .map(([label,value]) => `<div><dt>${label}</dt><dd>${hours(value)}</dd></div>`).join('')}</dl>` :
      `<p class="attendance-note">${esc(formats[state])}</p>${state === 'review' ? '<p class="attendance-note">Work and overtime are pending review.</p>' : ''}`}
    ${record?.review?.reason && state !== 'excluded' ? `<p class="attendance-note"><strong>Review reason</strong> ${esc(record.review.reason)}</p>` : ''}
    ${record?.leave ? `<p class="attendance-note"><strong>${LEAVE_TYPES[record.leave.kind]}</strong> · ${esc(record.leave.reason)}
      ${record.leave.amount ? ' · LKR ' + money(record.leave.amount) + (record.exception ? ' pending' : ' deduction') : ''}</p>` : ''}
    ${recorded.length ? `<div class="attendance-punches"><h4>Recorded punches</h4><ul>${recorded.map(punch =>
      `<li><span>${punch.time}${punch.direction ? ' ' + punch.direction : ' · Unlabeled'}</span>
        <small>${punch.source === 'Manual entry' ? punch.voidReason ? 'Manual · Voided' : 'Manual' : 'Device'}
        ${punch.exactRepeats ? ' · ' + countLabel(punch.exactRepeats,'exact repeat') : ''}</small>
        ${record.ignoredRepeats?.some(repeat => repeat.time === punch.time && repeat.direction === punch.direction) ?
          '<small>Ignored start repeat</small>' : ''}
        ${punch.reason || punch.voidReason ? `<span class="manual-reason">${esc(punch.reason || '')}${punch.voidReason ? (punch.reason ? ' · ' : '') + 'Void reason: ' + esc(punch.voidReason) : ''}</span>` : ''}
        ${!active.snapshot && punch.source === 'Manual entry' && !punch.voidReason ? btn('Void punch','void-punch','quiet',
          `${rawId(person.id)} data-date="${date}" data-index="${manual.findIndex(item =>
            item.time === punch.time && item.direction === punch.direction && !item.voidReason)}"`) : ''}</li>`).join('')}</ul></div>` : ''}
    ${active.snapshot ? '<p class="attendance-lock">Approved payroll · Read-only</p>' : sampleOnly ?
      state === 'review' ? `<div class="attendance-day-actions">${btn('Review options','sample-day')}</div>` : '' :
      state === 'upcoming' && !person.identityPending ?
      `<div class="attendance-day-actions">${btn('Record leave','leave','secondary',`${rawId(person.id)} data-date="${date}"`)}</div>` :
      state !== 'upcoming' ? `<div class="attendance-day-actions inline">${action}
      ${person.identityPending ? '' : btn('Record punch','manual-punch','secondary',`${rawId(person.id)} data-date="${date}"`) +
        btn(record?.leave ? 'Edit leave' : 'Record leave','leave','secondary',`${rawId(person.id)} data-date="${date}"`)}</div>` : ''}`;
}

function calendarGrid(person, month, model, active) {
  const { dates, offset } = model;
  const selected = dates.find(cell => cell.date === attendanceDate) || dates.find(cell => cell.state === 'review') ||
    dates.find(cell => cell.state === 'worked') || dates.find(cell => cell.today) || dates[0];
  attendanceDate = selected.date;
  const weeks = Array.from({ length: Math.ceil((dates.length + offset) / 7) }, (_, row) =>
    `<tr>${Array.from({ length: 7 }, (_, col) => {
      const cell = dates[row * 7 + col - offset];
      if (!cell) return '<td class="calendar-pad"></td>';
      const label = attendanceStates[cell.state];
      const pressed = cell === selected;
      return `<td><button type="button" class="calendar-date is-${cell.state}${cell.poya ? ' is-poya-date' : ''}" data-action="attendance-date" data-date="${cell.date}" data-state="${cell.state}"
        aria-label="${attendanceDateFormat.format(new Date(cell.date + 'T00:00:00Z'))}, ${cell.poya ? 'Poya, ' : ''}${label.label}" aria-controls="attendance-day-panel"
        aria-pressed="${pressed}" tabindex="${pressed ? 0 : -1}"${cell.today ? ' aria-current="date"' : ''}>
        <span class="calendar-number">${cell.day}</span><span class="calendar-tag"><span class="calendar-mark" aria-hidden="true">${cell.poya ? 'P' : label.mark}</span><span class="calendar-tag-text">${cell.poya ? 'Poya' : label.short}</span></span></button></td>`;
    }).join('')}</tr>`).join('');
  return `<div class="attendance-calendar-layout">
    <div><p class="sr-only" id="calendar-keys">Use arrow keys to move between dates and update the details. Tab moves past the calendar.</p>
    <table class="attendance-grid" aria-label="${monthLabel(month)} attendance" aria-describedby="calendar-keys">
      <thead><tr>${[...week.slice(1),week[0]].map((name, index) => `<th scope="col" class="${index > 4 ? 'calendar-weekend' : ''}">${name}</th>`).join('')}</tr></thead>
      <tbody>${weeks}</tbody></table></div>
    <section class="attendance-day-panel" id="attendance-day-panel" aria-labelledby="attendance-day-title">${attendanceDayContent(person, selected, active)}</section>
  </div>`;
}

function employeeMonths() {
  return Object.entries(workspace.months).filter(([, value]) => value.batch.punches.some(punch => punch.id === selectedId) ||
    Object.hasOwn(value.manualPunches || {},selectedId) || Object.hasOwn(value.reviewNames || {},selectedId))
    .map(([month]) => month).sort();
}

function attendanceSection(person, active) {
  const month = workspace.selected;
  const model = calendarMonth(person, month);
  const knownMonths = employeeMonths(), index = knownMonths.indexOf(month);
  const prior = knownMonths[index - 1], next = knownMonths[index + 1];
  const legend = Object.entries(attendanceStates).filter(([state]) =>
    ['worked','review','blank','excluded'].includes(state) || model.counts[state] > 0);
  const countHelp = { worked:'Accepted attendance', review:'Unresolved dates', blank:'Unrecorded through today',
    excluded:'Closed by review', upcoming:'Future dates without a record', paid:'Basic pay retained',
    unpaid:'Fixed deduction set by owner', nopay:'Fixed deduction set by owner', holiday:'Configured date without punches' };
  const monthButton = (symbol, target, description) => btn(symbol, 'attendance-month', 'secondary calendar-arrow',
    target ? `data-month="${target}" aria-label="${description}: ${monthLabel(target)}"` : `disabled aria-label="${description}"`);
  return `<section class="panel attendance-panel no-print" id="attendance-detail" aria-labelledby="attendance-title"><div class="panel-head"><div class="section-title tone-violet"><span class="surface-icon">${dashIcon('calendar')}</span><div>
    <h2 id="attendance-title" tabindex="-1">Attendance detail</h2><p>${person.shift.start}–${person.shift.end} · ${person.shift.break} min break · ${person.shift.days.map(d => week[d]).join(', ')}</p></div></div>
    ${active.snapshot || sampleOnly ? pill('Read-only', active.snapshot ? 'green' : '') : btn('Add reviewed date','add-reviewed-date','secondary',rawId(person.id))}</div>
    <div class="attendance-content">
      <dl class="attendance-month-counts" aria-label="Unique dates by attendance status">${legend.map(([state,label]) => `
        <div class="attendance-count is-${state}"><dt><span class="calendar-mark" aria-hidden="true">${label.mark}</span>${label.label}</dt>
        <dd>${model.counts[state]}<small>${countHelp[state]}</small></dd></div>`).join('')}</dl>
      <div class="attendance-month-toolbar"><div class="calendar-month-select">
        ${monthButton('‹', prior, 'Previous imported month')}${monthButton('›', next, 'Next imported month')}
        <h3 id="attendance-month-heading" tabindex="-1">${monthLabel(month)}</h3></div>
        <div class="attendance-switch" role="group" aria-label="Attendance view">
          ${['calendar','list'].map(view => btn(view === 'calendar' ? 'Calendar' : 'List', 'attendance-view', 'quiet',
            `data-view="${view}" aria-pressed="${attendanceView === view}"`)).join('')}</div></div>
      ${attendanceView === 'calendar' ? calendarGrid(person, month, model, active) : attendanceList(person, active)}
      <p class="attendance-caption">Each date is counted once. No record covers dates through today in Sri Lanka with no punches or attendance review. Upcoming dates have a separate count.</p>
    </div></section>`;
}

function payslipStatement(person, month, approved, brand) {
  const pay = person.pay;
  const amount = cents => Number.isSafeInteger(cents) ? money(cents) : 'Unavailable';
  const duration = minutes => Number.isSafeInteger(minutes) && minutes >= 0 ? hours(minutes) : 'Unavailable';
  const row = (label, value) => `<tr><th scope="row">${label}</th><td>${amount(value)}</td></tr>`;
  const columns = '<thead><tr><th scope="col">Description</th><th scope="col">Amount (LKR)</th></tr></thead>';
  const net = amount(pay?.net);
  const status = approved ? 'Approved' : 'DRAFT • Not approved';
  const reviewPending = !approved && (person.identityPending || person.days?.some(day => day.exception));
  const notes = [];
  if (reviewPending) notes.push('Attendance or identity review is pending.');
  if (!approved && person.epfAllowancePending) notes.push('EPF allowance setup is pending.');
  if (!approved && person.paymentException) notes.push(person.paymentException);
  if (!pay) notes.push('Salary figures are unavailable for this record.');
  return `<article class="print-payslip" aria-label="Payroll statement">
    <header class="print-statement-header"><div>
      ${brand?.name ? `<div class="print-brand">${brand.logo ? '<canvas class="brand-canvas" aria-hidden="true"></canvas>' : ''}
        <div><strong>${esc(brand.name)}</strong><div class="print-company-contact">${companyContact(brand)}</div></div></div>` :
        '<p class="print-app-identity">Generated with PixelCraft Payroll</p>'}
      <h1>Payroll Statement</h1>
    </div><p class="print-status ${approved ? '' : 'print-status-draft'}">${status}</p></header>
    <dl class="print-identity" aria-label="Employee and payroll period">
      <div class="print-employee"><dt>Employee</dt><dd>${esc(person.name)}</dd></div>
      <div><dt>Payroll period</dt><dd>${monthLabel(month)}</dd></div>
      <div><dt>Job ID</dt><dd>${esc(person.id)}</dd></div>
    </dl>
    <section class="print-section" aria-label="Earnings">
      <h2>Earnings</h2>
      <table>${columns}<tbody>
      ${row('Basic monthly salary',pay?.basic)}${row('Monthly allowances',pay?.allowance)}
      ${row('Overtime pay',pay?.overtime)}${row('Double overtime pay',pay?.doubleOvertime)}
      ${extraEarningLines(pay).map(([label,amount]) => row(label,amount)).join('')}
      </tbody><tfoot>${row('Gross earnings',pay?.gross)}</tfoot></table>
    </section>
    <section class="print-section" aria-label="Employee deductions">
      <h2>Employee deductions</h2>
      <table>${columns}<tbody>${row('Employee EPF',pay?.employeeEPF)}
      ${pay?.leaveDeduction ? row('Leave and no-pay deductions',pay.leaveDeduction) : ''}
      ${pay?.advances ? row('Advance recovery',pay.advances) : ''}
      ${pay?.otherDeductions ? row('Other deductions',pay.otherDeductions) : ''}</tbody></table>
    </section>
    <section class="print-net" aria-label="Net before tax">
      <h2>Net before tax</h2>
      <p class="${net.length > 15 ? 'print-net-wide' : ''}">${Number.isSafeInteger(pay?.net) ? 'LKR ' : ''}${net}</p>
    </section>
    <div class="print-meta"><section class="print-section" aria-label="Employer contributions">
      <h2>Employer contributions</h2>
      <table>${columns}<tbody>${row('Employer EPF',pay?.employerEPF)}${row('Employer ETF',pay?.employerETF)}</tbody></table>
    </section>
    <section class="print-section print-attendance" aria-label="Attendance summary">
      <h2>Attendance summary</h2>
      <dl><div><dt>Regular hours</dt><dd>${duration(person.counts?.regular)}</dd></div>
      <div><dt>Overtime hours</dt><dd>${duration(person.counts?.ot)}</dd></div>
      <div><dt>Double OT hours</dt><dd>${duration(person.counts?.double)}</dd></div>
      ${pay?.saturdayMinutes ? `<div><dt>Saturday extra OT</dt><dd>${duration(pay.saturdayMinutes)}</dd></div>` : ''}</dl>
    </section></div>
    ${notes.length ? `<footer class="print-statement-footer">${notes.join(' ')}</footer>` : ''}
  </article>`;
}

function detail(data) {
  const p = data?.people.find(person => person.id === selectedId);
  if (!p) return run(data);
  const active = draft(), pay = p.pay;
  return `<button class="text-button back no-print" data-action="detail-back">← ${detailSource === 'roster' ? 'Employee roster' : 'Payroll run'}</button>` +
    heading(esc(p.name), `Job ID ${esc(p.id)} · ${monthLabel(workspace.selected)} · ${active.snapshot ? 'Approved' : 'Draft'}`,
      btn(dashIcon('calendar') + 'Attendance','attendance-jump') +
      btn('Print / Save PDF','print',sampleOnly ? 'primary' : 'secondary') + btn('Export employee CSV','export-one','secondary', pay ? '' : 'disabled')) +
    epfWarning(active) + (p.epfAllowancePending ? '<p class="panel panel-body form-error">Enter the EPF-eligible portion of this employee’s monthly allowances to complete the draft EPF calculation.</p>' : '') +
    (p.paymentException ? `<p class="panel panel-body form-error">${esc(p.paymentException)} Review the leave and payroll adjustments before approval.</p>` : '') +
    (p.names.length > 1 ? `<section class="panel approval approval-surface no-print ${p.identityPending ? 'tone-amber' : 'tone-teal'}">${sectionTitle(
      p.identityPending ? 'Confirm employee identity' : 'Employee identity confirmed',
      p.names.map(esc).join(' · ') + (p.identityResolution ? ' · ' + esc(p.identityResolution.reason) : ''), 'employees',p.identityPending ? 'amber' : 'teal')}
      ${active.snapshot ? '' : btn('Review names','identity','secondary',rawId(p.id))}</section>` : '') +
    `<section class="panel payslip workflow-surface"><div class="panel-head">${sectionTitle('Individual payroll', (active.snapshot ? 'Approved payslip' : 'Draft calculation') + ' · LKR','pay','teal')}
      ${active.snapshot ? '' : btn('Edit employee','employee','secondary no-print',rawId(p.id))}</div>
    ${pay ? `<div class="payslip-net tone-teal"><span class="surface-icon">${dashIcon('pay')}</span><div><small>Net before tax</small>
      <strong><span>LKR</span> ${money(pay.net)}</strong></div></div><div class="payslip-grid">
      <section><h3>Earnings and deductions</h3><dl>${payLines([['Basic monthly salary',pay.basic],['Monthly allowances',pay.allowance],['Overtime pay',pay.overtime],['Double overtime pay',pay.doubleOvertime],
        ...extraEarningLines(pay), ['Gross pay',pay.gross],['Employee EPF deduction',pay.employeeEPF],
        ...(pay.leaveDeduction ? [['Leave and no-pay deductions',pay.leaveDeduction]] : []), ...(pay.advances ? [['Advance recovery',pay.advances]] : []),
        ...(pay.otherDeductions ? [['Other deductions',pay.otherDeductions]] : [])])}</dl></section>
      <section><h3>Contribution bases and employer costs</h3><dl>${payLines([['Overtime salary basis',pay.otBasis],['EPF earnings basis',pay.epfBase],['ETF earnings basis',pay.etfBase],['Employer EPF',pay.employerEPF],['Employer ETF',pay.employerETF],['Total employer cost',pay.cost]])}</dl></section>
    </div>` : surfaceEmpty('Pay calculation pending',p.identityPending ? 'Confirm this job ID’s identity to calculate pay.' :
      'Save this employee’s salary to calculate pay.','pay','', 'teal')}
    <div class="panel-foot muted">Attendance · ${hours(p.counts.regular)} regular · ${hours(p.counts.ot)} OT · ${hours(p.counts.double)} double OT
      ${pay?.saturdayMinutes ? ' · ' + hours(pay.saturdayMinutes) + ' Saturday extra OT' : ''}
      ${pay?.workedDates == null ? '' : ' · ' + countLabel(pay.workedDates,'worked date')}
      ${p.paidLeave == null ? '' : ' · Paid leave ' + p.paidLeave + ' of 4 days used · ' + Math.max(0,4 - p.paidLeave) + ' remaining'}</div></section>
    ${adjustmentsSection(p,active)}
    ${attendanceSection(p, active)}
    ${payslipStatement(p, workspace.selected, !!active.snapshot, statementBrand(active))}`;
}

function extraEarningLines(pay) {
  if (!pay) return [];
  return [['Saturday Additional OT',pay.saturdayOvertime],['Poya Day Additional Pay',pay.poyaPay],
    ['Attendance Allowance',pay.attendanceAllowance],['Leave Allowance',pay.leaveAllowance],['Sales Allowance',pay.salesAllowance],
    ['Additional earnings',(pay.additionalEarnings || 0) - (pay.leaveAllowance || 0) - (pay.salesAllowance || 0)]]
    .filter(([,amount]) => amount);
}

function payLines(lines) {
  return lines.map(([label, amount]) => `<div><dt>${label}</dt><dd>${money(amount)}</dd></div>`).join('');
}

function adjustmentsSection(person,active) {
  const adjustments = person.adjustments || [];
  return `<section class="panel workflow-surface no-print"><div class="panel-head">${sectionTitle('Payroll adjustments','Additional earnings, advances and deductions for this month.','pay','violet')}
    ${!active.snapshot && !person.identityPending ? btn('Add adjustment','adjustment','secondary',rawId(person.id)) : ''}</div>
    ${adjustments.length ? `<ul class="review-list exception-list">${adjustments.map((item,index) => {
      const bases = [item.ot && 'OT',item.epf && 'EPF',item.etf && 'ETF'].filter(Boolean).join(', ');
      return `<li><div><div class="inline"><strong>${ADJUSTMENT_TYPES[item.kind]} · LKR ${money(item.amount)}</strong>
        ${item.voidReason ? pill('Voided','violet') : ''}</div>
        ${item.reason || bases ? `<small>${esc(item.reason)}${bases ? (item.reason ? ' · ' : '') + 'Earning bases: ' + bases : ''}</small>` : ''}
        ${item.voidReason ? `<small>Void reason: ${esc(item.voidReason)}</small>` : ''}</div>
        ${active.snapshot || item.voidReason ? '' : btn('Void','void-adjustment','secondary',`${rawId(person.id)} data-index="${index}"`)}</li>`;
    }).join('')}</ul>` : '<p class="panel-body muted">No adjustments recorded.</p>'}</section>`;
}

const number = (data, key, min, max, scale = 1) => {
  const value = String(data.get(key) ?? '').trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) throw Error('Enter a valid number for ' + key + '.');
  const units = Math.round(Number(value) * scale);
  if ((scale === 1 && !Number.isInteger(Number(value))) || units < min || units > max) throw Error('Check the allowed range for ' + key + '.');
  return units;
};
const numField = (label, name, value, min, max, step = 1) =>
  field(label, name, value, `type="number" min="${min}" max="${max}" step="${step}" required`);
const check = (name, label, checked = false) => `<label class="check"><input type="checkbox" name="${name}"${checked ? ' checked' : ''}> <span>${label}</span></label>`;
function shiftFields(shift) {
  return `<div class="form-grid">${field('Shift start','start',shift.start,'type="time" required')}${field('Shift end','end',shift.end,'type="time" required')}
    ${numField('Unpaid break (minutes)','break',shift.break,0,720)}</div>
    <fieldset><legend>Scheduled workdays</legend><div class="days">${week.map((name,i) => check('day-' + i,name,shift.days.includes(i))).join('')}</div></fieldset>`;
}
function readShift(data) {
  const start = data.get('start'), end = data.get('end'), pause = number(data,'break',0,720);
  const minute = str => Number(str.slice(0,2)) * 60 + Number(str.slice(3));
  const span = (minute(end) - minute(start) + 1440) % 1440;
  if (!(span > pause)) throw Error('Shift duration must be longer than the unpaid break.');
  return { start, end, break: pause, days: week.map((_,i) => i).filter(i => data.has('day-' + i)) };
}

function employeeDialog(id) {
  const active = editable(), p = personById(id);
  const person = p.person;
  const custom = !!person?.shift && Object.keys(person.shift).length > 0;
  dialog('Employee setup', `<p class="muted">${esc(p.name)} · Job ID ${esc(id)}</p><div class="form-grid">
    ${numField('Basic monthly salary · LKR','basic',person ? person.basic / 100 : '',0.01,10000000,0.01)}
    ${numField('Monthly allowances · LKR','allowance',person ? person.allowance / 100 : 0,0,10000000,0.01)}
    ${numField('EPF-eligible allowance portion · LKR','epfAllowance',person?.epfAllowance == null && person?.allowance ? '' : (person?.epfAllowance ?? 0) / 100,0,10000000,0.01)}</div>
    <p class="muted">Enter 0 if none of the allowances qualify for EPF. This portion is already included in monthly allowances and is used only with the eligible-allowances EPF basis.</p>
    ${check('override','Use a custom shift, break and workdays',custom)}
    <fieldset id="employee-shift"${custom ? '' : ' hidden disabled'}><legend>Employee shift</legend>${shiftFields(effectiveShift(person,active.policy))}</fieldset>
    <p class="muted">A custom end time earlier than the start time creates an overnight shift for manual attendance review.</p>`, async data => {
    const allowance = number(data,'allowance',0,1e9,100);
    const epfAllowance = number(data,'epfAllowance',0,1e9,100);
    if (epfAllowance > allowance) throw Error('The EPF-eligible portion cannot exceed total monthly allowances.');
    const value = { basic: number(data,'basic',1,1e9,100), allowance, epfAllowance,
      shift: data.has('override') ? readShift(data) : {} };
    await setDraft({ ...active, roster: { ...active.roster, [id]: value } }, { roster: { ...workspace.roster, [id]: value } });
    tell('Employee settings saved.');
  }, 'Save employee', { full:true, icon:'employees', tone:'teal' });
}

const bases = [['basic','Basic pay'],['fixed','Basic + allowances'],['gross','Gross including overtime']];
const epfBases = [['fixed','Basic + eligible allowances'],['basic','Basic pay only']];
const daysPay = [['standard','Standard schedule calculation'],['ot','All worked minutes at OT'],['double','All worked minutes at double OT']];
function policyDialog(confirm) {
  const active = draft() ? editable() : null;
  const p = effectivePolicy(active?.policy || workspace.policy, active?.rulesConfirmed);
  if (p.groMarket && startWithGroMarket && key === 'live') {
    const month = active ? workspace.selected : '';
    dialog(confirm ? 'Review and confirm pay rules' : 'Edit pay rules', `
      <h3>GRO Market payroll rules</h3>
      <p class="muted">Daily OT starts after 9 hours, including the meal break. Saturday OT starts after 5 hours, including the meal break, with 3 additional hours at 1.5× when the full Saturday is worked. The first three daily OT hours are paid at 1.5× and the rest at 2×.</p>
      <p class="muted">Full-day Poya pay is one day of basic salary. EPF and ETF use basic salary. Paid leave is 4 days per month.</p>
      ${active ? `<label class="field"><span>Poya dates (YYYY-MM-DD)</span><textarea name="poya" rows="2">${p.holidays.join(', ')}</textarea></label>
        <p class="muted">${poyaDates(month).length ? 'Official Poya dates are filled automatically.' : 'The built-in Poya calendar covers 2025–2027. Enter the official dates for this month.'}</p>` :
        '<p class="muted">Poya dates fill in when you open a payroll month.</p>'}
      <label class="field"><span>Expected first punch for unlabeled attendance</span><input type="time" name="punchStart" value="${p.shift.start}" required></label>
      ${confirm ? check('confirmed','I have reviewed these settings for this payroll month.') : ''}
    `, async data => {
      const holidays = String(data.get('poya') ?? '').split(/[,\s]+/).filter(Boolean);
      if (holidays.some(date => !validDate(date) || !date.startsWith(month + '-'))) throw Error('Enter valid Poya dates for this month.');
      if (confirm && !data.has('confirmed')) throw Error('Confirm that you have reviewed this month’s settings.');
      const policy = groMarketPolicy({ ...p, holidays, shift:{ ...p.shift, start:data.get('punchStart') } },month);
      if (active) await setDraft({ ...active, policy, rulesConfirmed:confirm });
      else await commit({ ...workspace, policy });
      tell(confirm ? 'Month pay rules confirmed.' : 'Pay rules saved.');
    }, confirm ? 'Confirm pay rules' : 'Save pay rules', { full:true, icon:'rules', tone:'violet' });
    return;
  }
  dialog(confirm ? 'Review and confirm pay rules' : 'Edit pay rules', `
    ${check('groMarket','Use GRO Market payroll rules',p.groMarket)}
    <p class="muted">GRO Market uses daily punch duration, a one-hour meal break, Saturday extra OT and basic-only EPF and ETF. Mark Poya dates below for full-day additional pay.</p>
    <h3>Default schedule</h3>${shiftFields(p.shift)}
    <h3>Overtime and special dates</h3><div class="form-grid">
      ${numField('Monthly divisor (days)','divisor',p.divisor,1,366)}
      ${numField('Standard day (minutes)','standard',p.standard,1,1440)}
      ${numField('OT multiplier','ot',p.ot/100,1,10,0.01)}
      ${numField('Double OT multiplier','double',p.double/100,1,10,0.01)}
      ${select('Overtime salary basis','otBasis',bases.slice(0,2),p.otBasis)}
      ${select('Rest-day treatment','rest',daysPay,p.rest)}
      ${select('Holiday treatment','holiday',daysPay,p.holiday)}</div>
      <label class="field"><span>Holiday dates (Poya dates for GRO Market, YYYY-MM-DD)</span><textarea name="holidays" rows="2">${p.holidays.join(', ')}</textarea></label>
    <h3>Punch validation</h3>
    ${check('infer','Automatically detect IN/OUT from unlabeled punches on aligned daytime shifts',p.infer)}
    <p class="muted">The first punch must be near the shift start and the last near the shift end. An accidental start repeat is measured from the first punch. Set the repeat window to 0 to disable it.</p>
    <div class="form-grid">
      ${numField('Start tolerance (± minutes)','arrival',p.arrival,0,240)}
      ${numField('Start repeat window (minutes)','repeatStart',p.repeatStart,0,10)}
      ${numField('Early finish tolerance (minutes)','early',p.early,0,480)}
      ${numField('Latest finish after shift (minutes)','extension',p.extension,0,480)}
      ${numField('Maximum punch span (minutes)','max',p.max,1,1440)}</div>
    <h3>EPF and ETF</h3><div class="form-grid">
      ${select('EPF earnings basis','epfBasis',epfBases,requiresEPFBasisReview(p) ? DEFAULT_POLICY.epfBasis : p.epfBasis)}
      ${select('ETF earnings basis','etfBasis',bases,p.etfBasis)}
      ${numField('Employee EPF (%)','epfEmployee',p.epfEmployee/100,0,100,0.01)}
      ${numField('Employer EPF (%)','epfEmployer',p.epfEmployer/100,0,100,0.01)}
      ${numField('Employer ETF (%)','etfEmployer',p.etfEmployer/100,0,100,0.01)}</div>
    <p class="muted">EPF excludes overtime. With the eligible-allowances basis, enter only the qualifying portion in Employee setup. ETF uses its own selected earnings basis.</p>
    ${active ? check('default','Also save these settings as organization defaults') : ''}
    ${confirm ? check('confirmed','I have reviewed these settings for this payroll month.') : ''}
  `, async data => {
    const holidays = [...new Set(String(data.get('holidays')).split(/[,\s]+/).filter(Boolean))].sort();
    if (holidays.some(date => !validDate(date))) throw Error('Enter valid holiday dates in YYYY-MM-DD format.');
    if (confirm && !data.has('confirmed')) throw Error('Confirm that you have reviewed this month’s settings.');
    const policy = { shift: readShift(data), holidays, infer: data.has('infer'), groMarket:data.has('groMarket'),
      divisor: number(data,'divisor',1,366), standard: number(data,'standard',1,1440),
      ot: number(data,'ot',100,1000,100), double: number(data,'double',100,1000,100),
      otBasis: data.get('otBasis'), rest: data.get('rest'), holiday: data.get('holiday'),
      arrival: number(data,'arrival',0,240), early: number(data,'early',0,480),
      repeatStart: number(data,'repeatStart',0,10),
      extension: number(data,'extension',0,480), max: number(data,'max',1,1440),
      epfBasis: data.get('epfBasis'), etfBasis: data.get('etfBasis'),
      epfEmployee: number(data,'epfEmployee',0,10000,100), epfEmployer: number(data,'epfEmployer',0,10000,100),
      etfEmployer: number(data,'etfEmployer',0,10000,100) };
    if (!policy.groMarket && policy.double < policy.ot) throw Error('Double overtime must be at least the overtime multiplier.');
    const savedPolicy = effectivePolicy(policy,true);
    if (active) await setDraft({ ...active, policy:savedPolicy, rulesConfirmed: confirm },
      data.has('default') ? { policy:savedPolicy } : {});
    else await commit({ ...workspace, policy:savedPolicy });
    tell(confirm ? 'Month pay rules confirmed.' : 'Pay rules saved.');
  }, confirm ? 'Confirm pay rules' : 'Save pay rules', { full:true, icon:'rules', tone:'violet' });
}

function importDialog() {
  importData = null;
  importSource = '';
  dialog('Import attendance', `<p class="muted">Select your attendance CSV to preview all detected payroll months.</p>
    <label class="file-zone"><span class="surface-icon">${dashIcon('upload')}</span><strong>Choose attendance CSV</strong><input id="csv-input" type="file" accept=".csv,text/csv"></label>
    ${field('Bulk basic monthly salary · LKR','bulkBasic',35000,'type="number" min="0.01" max="10000000" step="0.01"')}
    <p class="muted">Applies to matched job IDs in all their unapproved drafts and future defaults. Clear the field to keep existing salaries.</p>
    <div id="import-preview" aria-live="polite"></div>`, async data => {
    const plan = planAttendanceImport(importData, workspace, data.get('month') || '');
    const basic = String(data.get('bulkBasic') ?? '').trim() ? number(data,'bulkBasic',1,1e9,100) : null;
    const update = sharedAccount?.entitlement?.managed ? await sharedRequest('/api/workspace/import',
      { csv:importSource,month:data.get('month') || '',basic,replace:data.has('replace'),revision:workspace.revision },'POST') :
      applyAttendanceImport(workspace, plan, basic, data.has('replace'));
    if (sharedAccount?.entitlement?.managed) {
      workspace = update.workspace;
      await refreshEntitlement();
    }
    else await commit(update.workspace);
    page = 'run';
    const { imported, unchanged, locked, conflict, salaryDrafts } = update.counts;
    tell(`Months: ${imported} imported, ${unchanged} unchanged, ${locked} locked, ${conflict} conflicting. Salaries updated in ${salaryDrafts} drafts.`);
  }, 'Import all detected months', { full:true, icon:'upload' });
  modal.querySelector('[type=submit]').disabled = true;
}
function importPreview(month = '') {
  const preview = document.querySelector('#import-preview');
  const months = [...importData.months.keys()].sort();
  const submit = modal.querySelector('[type=submit]');
  if (!months.length) {
    preview.innerHTML = `<p class="form-error">No valid calendar month found. ${importData.unassigned.excluded} blank-name rows excluded and ${importData.unassigned.issues.length} records flagged.</p>`;
    submit.disabled = true;
    return;
  }
  const plan = planAttendanceImport(importData, workspace, month);
  const labels = { new: 'New', unchanged: 'Unchanged', locked: 'Approved · skipped', conflict: 'Changed · skipped' };
  const totals = { new: 0, unchanged: 0, locked: 0, conflict: 0 };
  const list = plan.entries.map(({ month, batch, status }) => {
    totals[status]++;
    const c = coverage(batch);
    return `<li><div><strong>${monthLabel(month)}</strong><small>${countLabel(c.employees,'employee')} · ${c.punches} unique punches · ${countLabel(c.days,'date')}</small>
      <small>${c.excluded} excluded by name · ${c.duplicates} repeats · ${c.flagged} flagged</small></div>
      ${pill(labels[status], status === 'conflict' ? 'amber' : status === 'new' ? 'green' : '')}</li>`;
  });
  preview.innerHTML = select('Months to import','month', [['','All detected months (' + months.length + ')'],
    ...months.map(m => [m, monthLabel(m)])],month) +
    `<div class="import-counts"><strong>${totals.new} new · ${totals.unchanged} unchanged · ${totals.locked} locked · ${totals.conflict} conflicting</strong>
    <small>${plan.ids.size} matched job IDs · ${importData.total} total CSV records · ${importData.unassigned.excluded} blank-name records without a valid month</small></div>
    <ul class="review-list import-months" aria-label="Detected months in calendar order">${list.join('')}</ul>` +
    (importData.unassigned.issues.length ? `<p class="muted">${importData.unassigned.issues.length} flagged records lack a valid month. They are assigned once to ${monthLabel(plan.entries[0].month)} for review if its attendance is imported.</p>` : '') +
    (month && totals.conflict ? check('replace','Replace device attendance for this draft. Saved attendance reviews and manual punches are kept. Changed evidence and pay rules require confirmation again.') : '');
  submit.textContent = month ? 'Import selected month' : 'Import all detected months';
  submit.disabled = false;
}

function reviewDay(id, date) {
  const active = editable(), p = personById(id);
  const day = p.days.find(item => item.date === date);
  const reason = day?.review?.reason || '';
  const livePunches = day?.punches.filter(punch => !punch.voidReason) || [];
  const first = livePunches[0]?.time.slice(0,5) || p.shift.start;
  const last = livePunches.at(-1)?.time.slice(0,5) || p.shift.end;
  const review = day?.review?.source ? day.review : null;
  dialog('Review attendance', `<p class="muted">${esc(p.name)} · ${esc(id)}${date ? ' · ' + date : ''}</p>
    ${day?.punches.length ? `<div class="import-counts">${day.punches.map(punch => punch.time + (punch.direction ? ' ' + punch.direction : '')).join(' · ')}</div>` : ''}
    ${date ? '' : field('Work date in ' + monthLabel(workspace.selected),'date','','type="date" required')}
    ${select('Review decision','decision',[['interval','Enter verified worked interval'],['skip','Exclude this date’s punches from worked time'],...(day?.review ? [['clear','Remove review and recalculate']] : [])],day?.review?.skip ? 'skip' : 'interval')}
    <fieldset id="review-interval"${day?.review?.skip ? ' hidden disabled' : ''}><legend>Verified interval</legend><div class="form-grid">
    ${field('Start','start',review ? timeText(review.start).slice(0,5) : first,'type="time" required')}
    ${field('End','end',review ? timeText(review.end).slice(0,5) : last,'type="time" required')}
    ${numField('Unpaid break (minutes)','pause',review?.break ?? p.shift.break,0,720)}</div>
    ${check('next','End falls on the next calendar day',!!review && review.end >= 86400)}</fieldset>
    <label class="field"><span>Decision reason</span><textarea name="reason" rows="2" maxlength="500">${esc(reason)}</textarea></label>`, async data => {
    const target = date || data.get('date');
    if (!validDate(target) || target.slice(0,7) !== workspace.selected) throw Error('Choose a date in the selected payroll month.');
    if (!date && p.days.some(item => item.date === target)) throw Error('This date already exists. Open its review from Attendance detail.');
    const decision = data.get('decision');
    const explanation = String(data.get('reason')).trim();
    const reviews = { ...(Object.hasOwn(active.reviews,id) ? active.reviews[id] : {}) };
    if (decision === 'clear') delete reviews[target];
    else {
      if (!explanation) throw Error('Enter a reason for the review.');
      reviews[target] = decision === 'skip' ? { skip: true, reason: explanation } : manualInterval({
        start: data.get('start'), end: data.get('end'), next: data.has('next'),
        pause: number(data,'pause',0,720), reason: explanation,
      }, workspace.selected, target);
    }
    const pending = Object.hasOwn(active.reviewRecheck || {},id) ? active.reviewRecheck[id] : [];
    await setDraft({ ...active, reviews: { ...active.reviews, [id]: reviews },
      reviewRecheck:{ ...active.reviewRecheck, [id]:pending.filter(item => item !== target) } });
    attendanceDate = target;
    tell('Attendance review saved.');
  }, 'Save review', { full:true, icon:'calendar', tone:'amber' });
}

function manualPunchDialog(id, specifiedDate) {
  const person = id ? personById(id) : null;
  if (id && (!person || person.identityPending)) throw Error('Confirm the employee identity before recording a punch.');
  if (id) editable();
  const today = todayInColombo();
  const initialDate = specifiedDate || (workspace.selected && !today.startsWith(workspace.selected + '-') ?
    workspace.selected + '-01' : today);
  dialog('Record manual punch', `${person ? `<p class="muted">${esc(person.name)} · Job ID ${esc(id)}</p>` : `
    <div class="form-grid">${field('Job ID','manualId','','required maxlength="1000" autocomplete="off"')}
    ${field('Employee name','manualName','','required maxlength="1000" autocomplete="off"')}</div>`}
    <div class="form-grid">${field('Punch date','manualDate',initialDate,`type="date" max="${today}" required${specifiedDate ? ' readonly' : ''}`)}
    ${field('IN time','manualIn','','type="time" step="1"')}
    ${field('OUT time','manualOut','','type="time" step="1"')}</div>
    <label class="field"><span>Reason (optional)</span><textarea name="reason" rows="2" maxlength="500"></textarea></label>
    <p class="muted">Enter both times for the same date, or fill in just the missing punch.</p>`, async data => {
    const date = data.get('manualDate');
    if (date > todayInColombo()) throw Error('Enter a date through today in Sri Lanka.');
    await commit(addManualPunchTimes(workspace,{ id:id || data.get('manualId'), name:person?.name || data.get('manualName'),
      date,inTime:data.get('manualIn'), outTime:data.get('manualOut'), reason:data.get('reason') }));
    attendanceDate = date;
    tell(data.get('manualIn') && data.get('manualOut') ? 'IN and OUT recorded.' : 'Manual punch recorded.');
  }, 'Save punches', { full:!person, icon:'punches', tone:'teal' });
}

function voidPunchDialog(id,date,index) {
  const active = editable();
  dialog('Void manual punch', `<p>The entry will remain visible with the reason for voiding it.</p>
    <label class="field"><span>Reason</span><textarea name="reason" rows="2" maxlength="500" required></textarea></label>`, async data => {
    await setDraft(voidManualPunch(active,id,date,Number(index),String(data.get('reason'))));
    tell('Manual punch voided.');
  }, 'Void punch', { icon:'review', tone:'amber' });
}

function leaveDialog(id,date) {
  const active = editable(), person = personById(id);
  const groMarket = !!active.policy.groMarket;
  const previous = person.days.find(day => day.date === date)?.leave;
  dialog(previous ? 'Edit leave' : 'Record leave', `<p class="muted">${esc(person.name)} · ${date}</p>
    ${select('Leave treatment','leaveKind',[...Object.entries(LEAVE_TYPES).filter(([key]) => !groMarket || key !== 'unpaid' || previous?.kind === key),
      ...(previous ? [['remove','Remove leave entry']] : [])],previous?.kind || 'paid')}
    ${groMarket ? select('Leave duration','leaveDays',[['1','Full day'],['0.5','Half day']],String(previous?.days ?? 1)) :
      numField('Fixed deduction · LKR','leaveAmount',(previous?.amount || 0) / 100,0,10000000,0.01)}
    <label class="field"><span>Reason</span><textarea name="reason" rows="2" maxlength="500" required>${esc(previous?.reason)}</textarea></label>
    <p class="muted">${groMarket ? 'Four paid days per month. Record owner-approved extra leave as no-pay. A full no-pay day deducts basic salary divided by 30.' :
      'Paid leave retains monthly basic pay. For unpaid leave or no-pay, enter the fixed deduction.'}</p>`,
    async data => {
      const kind = data.get('leaveKind'), reason = String(data.get('reason') ?? '').trim();
      if (!reason) throw Error('Enter a reason for the decision.');
      const entry = kind === 'remove' ? null : { kind,reason,
        amount:groMarket || kind === 'paid' ? 0 : number(data,'leaveAmount',0,1e9,100),
        ...(groMarket ? { days:Number(data.get('leaveDays')) } : {}) };
      await setDraft(updateLeave(active,workspace.selected,id,date,entry));
      attendanceDate = date;
      tell(entry ? 'Leave decision saved.' : 'Leave entry removed.');
    }, 'Save leave decision', { icon:'calendar', tone:'violet' });
  if (!groMarket) modal.querySelector('[name=leaveAmount]').disabled = !previous || previous.kind === 'paid';
}

function adjustmentDialog(id) {
  const active = editable(), person = personById(id);
  dialog('Add payroll adjustment', `<p class="muted">${esc(person.name)} · Job ID ${esc(id)}</p>
    ${select('Category','adjustmentKind',Object.entries(ADJUSTMENT_TYPES),'allowance')}
    ${numField('Amount · LKR','adjustmentAmount','',.01,10000000,.01)}
    ${active.policy.groMarket ? '' : `<fieldset id="adjustment-bases"><legend>Earnings bases</legend>
    ${check('adjustmentOT','Include in the overtime rate basis')}
    ${check('adjustmentEPF','Include in EPF when eligible allowances are used')}
    ${check('adjustmentETF','Include in the ETF basis')}</fieldset>`}
    <label class="field"><span>Reason (optional)</span><textarea name="reason" rows="2" maxlength="500"></textarea></label>
    <p class="muted">Additions increase gross pay. Advances and deductions reduce net pay only.</p>`, async data => {
    const kind = data.get('adjustmentKind');
    await setDraft(addAdjustment(active,id,{ kind,amount:number(data,'adjustmentAmount',1,1e9,100),
      reason:String(data.get('reason') ?? '').trim(), ot:data.has('adjustmentOT'), epf:data.has('adjustmentEPF'), etf:data.has('adjustmentETF') }));
    tell('Payroll adjustment saved.');
  }, 'Save adjustment', { full:true, icon:'pay', tone:'violet' });
}

function voidAdjustmentDialog(id,index) {
  const active = editable();
  dialog('Void payroll adjustment','<p>The original entry and your correction reason will remain visible.</p>' +
    '<label class="field"><span>Reason</span><textarea name="reason" rows="2" maxlength="500" required></textarea></label>', async data => {
    await setDraft(voidAdjustment(active,id,Number(index),String(data.get('reason') ?? '').trim()));
    tell('Payroll adjustment voided.');
  }, 'Void adjustment', { icon:'review', tone:'amber' });
}

function reviewIssue(index) {
  const active = editable(), issue = active.batch.issues[index];
  dialog('Review import record', `<p><strong>Record ${issue.record} · ${esc(issue.reason)}</strong></p>
    <p class="muted">To use corrected punches, correct the CSV and re-import this month. You can also document why this record can be excluded.</p>
    <label class="field"><span>Reason for exclusion</span><textarea name="reason" rows="3" required maxlength="500">${esc(active.exclusions[index])}</textarea></label>`, async data => {
    const reason = String(data.get('reason')).trim();
    if (!reason) throw Error('Enter an exclusion reason.');
    await setDraft({ ...active, exclusions: { ...active.exclusions, [index]: reason } });
    tell('Import exclusion recorded.');
  }, 'Confirm exclusion', { icon:'review', tone:'amber' });
}

function reviewIdentity(id) {
  const active = editable(), person = personById(id);
  dialog('Review employee identity', `<p class="muted">More than one name was recorded for job ID ${esc(id)}. Confirm the punches belong to one employee or correct the source CSV and re-import.</p>
    ${select('Confirmed employee name','name',person.names.map(name => [name,name]),person.identityResolution?.name || '')}
    <label class="field"><span>Reason for using this identity</span><textarea name="reason" rows="3" maxlength="500" required>${esc(person.identityResolution?.reason)}</textarea></label>`, async data => {
    const reason = String(data.get('reason')).trim();
    if (!reason) throw Error('Enter an identity review reason.');
    await setDraft({ ...active, identity: { ...active.identity, [id]: { name: data.get('name'), reason } } });
    tell('Employee identity confirmed.');
  }, 'Confirm identity', { icon:'employees', tone:'teal' });
}

function download(name, text, type = 'text/csv;charset=utf-8') {
  downloadBlob(name,new Blob([(type.startsWith('text/csv') ? '\uFEFF' : '') + text], { type }));
}

function downloadBlob(name, blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function csvCell(value) {
  let safe = String(value ?? '');
  if (/^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/u.test(safe)) safe = "'" + safe;
  return '"' + safe.replaceAll('"','""') + '"';
}
function exportPayroll(single) {
  const active = draft();
  const people = single ? [personById(selectedId)] : result().people;
  const premiums = (active.snapshot?.policy || active.policy).groMarket;
  const rows = [['Month','Status','Employee Job ID','Employee Name','Currency','Regular Minutes','OT Minutes','Double OT Minutes',
    'Basic','Allowances','OT Pay','Double OT Pay','Gross','Employee EPF','Net Before Tax','Employer EPF','Employer ETF','Employer Cost',
    'OT Salary Basis','EPF Earnings Basis','ETF Earnings Basis','Attendance Exceptions']];
  if (premiums) rows[0].push('Saturday Additional OT Minutes','Saturday Additional OT Pay','Poya Days','Poya Day Additional Pay',
    'Leave Allowance','Sales Allowance','No-pay Leave Deduction','Worked Dates','Attendance Allowance');
  for (const p of people) {
    const amounts = ['basic','allowance','overtime','doubleOvertime','gross','employeeEPF','net','employerEPF','employerETF','cost','otBasis','epfBase','etfBase'];
    rows.push([workspace.selected, active.snapshot ? 'Approved' : 'Draft',p.id,p.name,'LKR',p.counts.regular,p.counts.ot,p.counts.double,
      ...amounts.map(k => p.pay ? (p.pay[k] / 100).toFixed(2) : ''), p.days.filter(day => day.exception).length]);
    if (premiums) {
      const amount = key => p.pay ? ((p.pay[key] ?? 0) / 100).toFixed(2) : '';
      rows.at(-1).push(p.pay?.saturdayMinutes ?? '',amount('saturdayOvertime'),p.pay?.poyaDays ?? '',amount('poyaPay'),
        amount('leaveAllowance'),amount('salesAllowance'),amount('leaveDeduction'),p.pay?.workedDates ?? '',amount('attendanceAllowance'));
    }
  }
  download(`pixelcraft-${single ? 'employee' : 'payroll'}-${workspace.selected}.csv`, rows.map(row => row.map(csvCell).join(',')).join('\r\n'));
}

function exportReport(overtime) {
  const periods = sharedMode ? sharedReport : payrollRegister(workspace,reportFrom,reportTo);
  const cents = value => Number.isSafeInteger(value) ? (value / 100).toFixed(2) : '';
  const headers = overtime ? ['Month','Status','Job ID','Employee','Regular minutes','OT minutes','Double OT minutes','OT pay (LKR)','Double OT pay (LKR)'] :
    ['Month','Status','Employees','Calculated pay','Unresolved','Regular minutes','OT minutes','Double OT minutes','Gross (LKR)','Employee EPF (LKR)','Net before tax (LKR)'];
  const rows = [headers];
  for (const item of periods) {
    const status = item.approved ? 'Approved' : 'Draft';
    if (overtime) rows.push(...item.people.map(p => [item.month,status,p.id,p.name,p.regular,p.ot,p.double,cents(p.overtime),cents(p.doubleOvertime)]));
    else rows.push([item.month,status,item.people.length,item.calculated,item.unresolved,item.totals.regular,item.totals.ot,
      item.totals.double,cents(item.totals.gross),cents(item.totals.epf),cents(item.totals.net)]);
  }
  download(overtime ? 'pixelcraft-overtime.csv' : 'pixelcraft-payroll-register.csv',rows.map(row => row.map(csvCell).join(',')).join('\r\n'));
}

const payslipSizes = { a5:['A5',148], a4:['A4',210], thermal80:['Thermal 80 mm',80], thermal58:['Thermal 58 mm',58] };
const paperSizeField = () => select('Paper size','paperSize',Object.entries(payslipSizes).map(([key,[label]]) => [key,label]),'a5');
const paperSize = data => Object.hasOwn(payslipSizes,data.get('paperSize')) ? data.get('paperSize') : 'a5';

function printPayslipDialog() {
  const active = draft();
  dialog('Print / Save PDF', `${paperSizeField()}
    <p class="muted">Choose Save as PDF or a printer in your browser’s print dialog. For a thermal printer, select the matching roll size in the printer settings.</p>`, data => {
    printBatch = { month:workspace.selected, approved:!!active.snapshot, brand:statementBrand(active),
      people:[personById(selectedId)], format:paperSize(data) };
  }, 'Continue to print', { icon:'pay', tone:'teal' });
}

function independentStatements(people,month,approved,brand,format) {
  const rules = [...document.styleSheets].flatMap(sheet => Array.from(sheet.cssRules));
  const pageRules = rules.filter(rule => rule.cssText.startsWith('@page payslip-'));
  const media = rules.find(rule => rule.conditionText === 'print');
  if (!pageRules.length || !media) throw Error('The payslip print stylesheet is unavailable.');
  const printStyles = [...media.cssRules].filter(rule => rule.selectorText?.startsWith('.print-') ||
    rule.selectorText?.startsWith('html[data-payslip'))
    .map(rule => rule.cssText).join('\n');
  const width = payslipSizes[format][1];
  const styles = `${pageRules.map(rule => rule.cssText).join('\n')}
    * {box-sizing:border-box} body { margin:0; background:#f5f5f9; } h1,h2,p,dl,dd {margin:0}
    table {text-align:left} ${printStyles}
    @media screen {.print-payslip{max-width:${width}mm;margin:10px auto;border:1px solid #ddd}
      .print-instruction{max-width:${width}mm;margin:10px auto;text-align:center;font:14px Arial;color:#43375e}}
    @media print {body{background:white}.print-instruction{display:none}}`;
  return people.map((person,index) => {
    const statement = payslipStatement(person,month,approved,brand);
    const body = brand?.logo ? statement.replace('<canvas class="brand-canvas" aria-hidden="true"></canvas>',
      `<img src="${esc(brand.logo)}" alt="">`) : statement;
    const id = person.id.replace(/[^a-zA-Z0-9-]/g,'-').slice(0,35);
    return { name:`payslip-${month}-${index + 1}-${id || 'employee'}.html`, text:
      `<!doctype html><html lang="en" data-payslip="${format}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
      <title>Payroll Statement · ${monthLabel(month)}</title><style>${styles}</style></head><body>
      <p class="print-instruction">Use your browser’s Print command to save this statement as a PDF.</p>${body}</body></html>` };
  });
}

function batchPayslipDialog() {
  const active = draft(), current = result(), month = workspace.selected;
  const approved = !!active.snapshot, brand = statementBrand(active);
  dialog('Bulk employee payslips', `<p class="muted">${monthLabel(month)} · ${approved ? 'Approved' : 'Draft'}. Select the employees to include.</p>
    ${select('Output','batchMode',[['zip','Separate printable statements (ZIP)'],['print','Print as one owner batch (one page per employee)']],'zip')}
    ${paperSizeField()}
    <fieldset class="batch-employees"><legend>Employees</legend>${current.people.map(person =>
      `<label class="check"><input type="checkbox" name="batchIds" value="${esc(person.id)}"${approved ? ' checked' : ''}> <span>${esc(person.name)} · ${esc(person.id)}
      ${person.pay ? '' : ' · Amounts unavailable'}</span></label>`).join('')}</fieldset>
    ${approved ? '' : check('draftConsent','I want to export these unapproved draft statements.')}
    <p class="muted">The ZIP holds private employee files. Share each employee’s own statement only. The print batch is an owner copy.</p>`, data => {
    const ids = new Set(data.getAll('batchIds'));
    const people = current.people.filter(person => ids.has(person.id));
    if (!people.length) throw Error('Select at least one employee.');
    if (!approved && !data.has('draftConsent')) throw Error('Confirm that these statements are drafts.');
    const format = paperSize(data);
    if (data.get('batchMode') === 'print') {
      printBatch = { month, approved, brand, people, format };
      return;
    }
    downloadBlob(`pixelcraft-${month}-${approved ? 'approved' : 'draft'}-payslips.zip`,
      statementZip(independentStatements(people,month,approved,brand,format)));
    tell(`${countLabel(people.length,'statement')} downloaded.`);
  }, 'Prepare payslips', { full:true, icon:'pay', tone:'teal' });
}

async function openMonth(month) {
  if (!Object.hasOwn(workspace.months,month)) return;
  if (sampleOnly || sharedAccount?.entitlement?.readOnly) workspace = { ...workspace, selected:month };
  else await commit({ ...workspace, selected: month });
  page = 'run';
  render();
}

function selectAttendanceDate(date) {
  const person = personById(selectedId);
  const cell = person && calendarMonth(person, workspace.selected).dates.find(item => item.date === date);
  const panel = document.querySelector('#attendance-day-panel');
  if (!cell || !panel) return;
  attendanceDate = date;
  for (const button of document.querySelectorAll('.calendar-date')) {
    const selected = button.dataset.date === date;
    button.setAttribute('aria-pressed', selected);
    button.tabIndex = selected ? 0 : -1;
  }
  panel.innerHTML = attendanceDayContent(person, cell, draft());
}

async function openAttendanceMonth(month) {
  if (!employeeMonths().includes(month)) return;
  if (sampleOnly || sharedAccount?.entitlement?.readOnly) workspace = { ...workspace, selected:month };
  else await commit({ ...workspace, selected: month });
  attendanceDate = '';
  render();
  document.querySelector('#attendance-month-heading')?.focus({ preventScroll:true });
}

function featureInfo(gate) {
  const message = gate === 'growth' ? '<p>Growth or Business includes manual punches, leave, adjustments and advanced reports.</p><p class="muted">Example: submit a missed OUT punch with a reason and review it with the device attendance.</p>' :
    gate === 'expired' ? '<p>Your trial ended. You can view and download existing payroll. An owner can request manual activation under Plan and access.</p>' :
      publicSample ? '<p>This is a read-only demo with fictional records. You can review payroll and export sample results.</p>' :
      '<p>Sample payroll uses read-only synthetic records. Create a separate workspace to bring in your own records.</p>';
  modal.className = 'tone-indigo';
  modal.innerHTML = `<div class="modal-head"><h2 id="modal-title">${gate === 'growth' ? 'Growth feature' : 'Read-only access'}</h2>
    ${btn(dashIcon('close'),'close','icon','aria-label="Close"')}</div><div class="modal-body">${message}
    ${publicSample ? '' : `<a class="button primary" href="${sampleOnly ? '/signup' : '/shared'}">${sampleOnly ? 'Choose a plan' : 'Plan and access'}</a>`}</div>`;
  modal.showModal();
}

function sampleInfo(title,content) {
  modal.className = 'tone-indigo sample-inspector';
  modal.innerHTML = `<div class="modal-head"><h2 id="modal-title" tabindex="-1" autofocus>${title}</h2>
    ${btn(dashIcon('close'),'close','icon','aria-label="Close"')}</div><div class="modal-body">${content}</div>`;
  modal.showModal();
}

function jumpToPayrollSection(selector) {
  const section = document.querySelector(selector);
  if (!section) return;
  section.focus({ preventScroll:true });
  section.scrollIntoView({ block:'start', behavior:matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
}

async function loadSharedReport(from,to) {
  sharedReport = await sharedRequest('/api/reports?' + new URLSearchParams({ from,to }));
}

function trackExpiry() {
  const access = sharedAccount?.entitlement;
  if (access?.status !== 'trial') return;
  clearTimeout(accessTimer);
  accessTimer = setTimeout(async () => {
    try { sharedAccount = await sharedRequest('/api/session'); if (!modal.open) render(); }
    catch {}
  },Math.max(0,new Date(access.expiresAt).getTime() - Date.now()) + 50);
}

const actions = {
  close: () => modal.close(),
  'toggle-theme': () => {
    darkTheme = !darkTheme;
    applyTheme();
    try { localStorage.setItem(themeKey, darkTheme ? 'dark' : 'light'); } catch {}
  },
  switch: () => switchWorkspace(key === 'demo' ? 'live' : 'demo'),
  import: importDialog,
  'sample-import': () => {
    const counts = coverage(draft().batch);
    sampleInfo('Attendance import preview',`<p><strong>${monthLabel(workspace.selected)}</strong></p>
      <p>${countLabel(counts.punches,'unique punch')}, ${countLabel(counts.employees,'named employee')}, ${counts.excluded} excluded by name and ${counts.duplicates} exact repeats removed.</p>
      <p class="muted">${publicSample ? 'This demo uses a fictional device export. The import preview shows detected months, employee IDs and excluded records.' : 'In your own workspace, select a device CSV, check the detected months and employee IDs, then confirm the import. Use a payroll account to upload your file.'}</p>`);
  },
  'sample-issue': ({ index }) => {
    const issue = result().issues[Number(index)];
    if (!issue) return;
    sampleInfo('Sample import record',`<p><strong>Record ${issue.record} · ${esc(issue.reason)}</strong></p>
      <p>${[issue.name,issue.id && 'Job ID ' + issue.id,issue.date,issue.time].filter(Boolean).map(esc).join(' · ')}</p>
      <p class="muted">${issue.resolution ? esc(issue.resolution) : 'An owner can correct the device export or document why this record should be excluded.'}</p>`);
  },
  'sample-day': () => sampleInfo('Attendance review options','<p>An owner can enter a verified interval, exclude the punches with a reason, or correct the source data. The original punches remain visible for comparison.</p>'),
  'payroll-jump': () => jumpToPayrollSection('#employee-payroll'),
  settings: () => navigate('settings'),
  'edit-branding': brandingDialog,
  'backup-restore': restoreDialog,
  'backup-export': () => {
    const backup = createBackup(workspace,key);
    const json = JSON.stringify(backup);
    if (new Blob([json]).size > MAX_BACKUP_BYTES) throw Error('This workspace is too large for a single backup.');
    download(`pixelcraft-${key === 'live' ? 'local' : 'demo'}-backup-${backup.savedAt.slice(0,10)}.json`,json,'application/json');
    tell('Workspace backup downloaded.');
  },
  'batch-payslips': batchPayslipDialog,
  'reports': async () => { if (sharedMode) await loadSharedReport(reportFrom,reportTo); navigate('reports'); },
  'show-gate': ({ gate }) => featureInfo(gate),
  'export-register': () => exportReport(false),
  'export-ot': () => exportReport(true),
  detail: ({ id }) => {
    detailSource = sampleOnly && page === 'roster' ? 'roster' : 'run';
    selectedId = id;
    attendanceDate = '';
    attendanceView = 'calendar';
    navigate('detail');
  },
  'detail-back': () => {
    navigate(detailSource);
    if (sampleOnly) {
      const opener = [...document.querySelectorAll('main [data-action=detail]')].find(button => button.dataset.id === selectedId);
      opener?.focus();
    }
  },
  'manual-punch': ({ id,date }) => manualPunchDialog(id,date),
  'void-punch': ({ id,date,index }) => voidPunchDialog(id,date,index),
  leave: ({ id,date }) => leaveDialog(id,date),
  adjustment: ({ id }) => adjustmentDialog(id),
  'void-adjustment': ({ id,index }) => voidAdjustmentDialog(id,index),
  'attendance-date': ({ date }, event) => {
    selectAttendanceDate(date);
    const panel = document.querySelector('#attendance-day-panel');
    if (event.detail && panel && matchMedia('(max-width: 1140px)').matches && panel.getBoundingClientRect().top > innerHeight - 90) {
      panel.scrollIntoView({ block:'start', behavior:matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    }
  },
  'attendance-month': ({ month }) => openAttendanceMonth(month),
  'attendance-jump': () => {
    const title = document.querySelector('#attendance-title');
    title.focus({ preventScroll:true });
    title.scrollIntoView({ block:'start', behavior:matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  },
  'attendance-view': ({ view }) => {
    if (attendanceView === view) return;
    attendanceView = view;
    const person = personById(selectedId);
    document.querySelector('#attendance-detail').outerHTML = attendanceSection(person, draft());
    document.querySelector('.attendance-switch button[aria-pressed="true"]').focus({ preventScroll:true });
  },
  employee: ({ id }) => employeeDialog(id),
  day: ({ id, date }) => reviewDay(id,date),
  'add-reviewed-date': ({ id }) => reviewDay(id),
  issue: ({ index }) => reviewIssue(Number(index)),
  identity: ({ id }) => reviewIdentity(id),
  'edit-rules': () => policyDialog(false),
  'confirm-rules': () => policyDialog(true),
  approve: () => dialog('Approve monthly payroll', `<p>Save an approved snapshot for ${monthLabel(workspace.selected)}. The snapshot includes the pay rules, employees, calculations and attendance decisions. Approval locks this month.</p>`, async () => {
    const active = editable();
    const locked = approve(active,active.roster);
    locked.snapshot.payslipBranding = structuredClone(workspace.branding || null);
    await setDraft(locked);
    tell('Monthly payroll approved.');
  }, 'Approve payroll', { icon:'shield', tone:'teal' }),
  'open-month': ({ month }) => openMonth(month),
  'review-section': () => {
    if (sampleOnly && document.querySelector('#import-exceptions')) { jumpToPayrollSection('#import-exceptions'); return; }
    const panel = document.querySelector('#review-section');
    if (panel) { panel.focus(); panel.scrollIntoView({ block:'nearest' }); }
    else tell('Import attendance to begin the review.');
  },
  print: printPayslipDialog,
  export: () => exportPayroll(false),
  'export-one': () => exportPayroll(true),
};
function navigate(target) {
  page = target;
  render();
  window.scrollTo(0, 0);
  document.querySelector('main').focus({ preventScroll:true });
}
for (const [id] of nav) actions[id] = () => navigate(id);

document.addEventListener('click', async event => {
  const target = event.target.closest('[data-action]');
  if (!target || target.disabled || saving) return;
  event.preventDefault();
  try {
    const gate = actionGate(target.dataset.action);
    if (gate) featureInfo(gate);
    else await actions[target.dataset.action]?.(target.dataset, event);
  }
  catch (error) { tell(error.message, true); }
});

document.addEventListener('keydown', event => {
  const button = event.target.closest('.calendar-date');
  if (!button || event.altKey || event.ctrlKey || event.metaKey) return;
  const buttons = [...document.querySelectorAll('.calendar-date')];
  const index = buttons.indexOf(button);
  const offset = { ArrowLeft:-1, ArrowRight:1, ArrowUp:-7, ArrowDown:7 }[event.key];
  let target = buttons[index + offset];
  if (event.key === 'Home' || event.key === 'End') {
    const weekday = (new Date(button.dataset.date + 'T00:00:00Z').getUTCDay() + 6) % 7;
    target = buttons[event.key === 'Home' ? Math.max(0,index - weekday) : Math.min(buttons.length - 1,index + 6 - weekday)];
  } else if (offset === undefined) return;
  event.preventDefault();
  if (!target) return;
  selectAttendanceDate(target.dataset.date);
  target.focus();
});

document.addEventListener('input', event => {
  if (event.target.id !== 'employee-search') return;
  const terms = event.target.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  let matches = 0;
  for (const row of document.querySelectorAll('[data-employee]')) {
    row.hidden = !terms.every(term => row.dataset.employee.includes(term));
    if (!row.hidden) matches++;
  }
  document.querySelector('#employee-no-match').hidden = matches > 0;
  document.querySelector('#employee-search-status').textContent = terms.length ? `${matches} employee${matches === 1 ? '' : 's'} found.` : '';
});

function updateTrendTip(event) {
  const point = event.target.closest('.trend-point');
  if (!point || (event.relatedTarget instanceof Node && point.contains(event.relatedTarget))) return;
  const tip = point.closest('.trend-plot').querySelector('.trend-tip');
  if (event.type === 'focusin' || event.type === 'pointerover') {
    tip.textContent = point.dataset.chartTip;
    tip.hidden = false;
  } else if (event.type === 'focusout' ? !point.matches(':hover') : !point.matches(':focus')) {
    tip.hidden = true;
  }
}
for (const event of ['focusin', 'focusout', 'pointerover', 'pointerout']) {
  document.addEventListener(event, updateTrendTip);
}

document.addEventListener('change', async event => {
  try {
    const target = event.target;
    if (target.name === 'reportFrom' || target.name === 'reportTo') {
      const from = target.name === 'reportFrom' ? target.value : reportFrom;
      const to = target.name === 'reportTo' ? target.value : reportTo;
      if (from && to && from > to) {
        tell('Choose an end month on or after the start month.',true);
        target.value = target.name === 'reportFrom' ? reportFrom : reportTo;
        return;
      }
      reportFrom = from;
      reportTo = to;
      if (sharedMode) await loadSharedReport(from,to);
      render();
      document.querySelector(`[name="${target.name}"]`)?.focus({ preventScroll:true });
    }
    if (target.id === 'backup-input') await previewBackup(target);
    if (target.name === 'leaveKind') {
      const amount = modal.querySelector('[name=leaveAmount]');
      if (amount) amount.disabled = !['unpaid','nopay'].includes(target.value);
    }
    if (target.name === 'adjustmentKind') {
      const group = modal.querySelector('#adjustment-bases');
      if (!group) return;
      group.disabled = group.hidden = ['advance','deduction'].includes(target.value);
      const epf = group.querySelector('[name=adjustmentEPF]');
      epf.disabled = target.value === 'bonus';
      if (epf.disabled) epf.checked = false;
    }
    if (target.id === 'current-month') {
      await openMonth(target.value);
      if (sampleOnly) document.querySelector('#current-month')?.focus({ preventScroll:true });
    }
    if (target.name === 'override') {
      const section = document.querySelector('#employee-shift');
      section.hidden = section.disabled = !target.checked;
    }
    if (target.name === 'decision') {
      const section = document.querySelector('#review-interval');
      section.hidden = section.disabled = target.value !== 'interval';
    }
    if (target.id === 'csv-input') {
      const preview = document.querySelector('#import-preview');
      modal.querySelector('[type=submit]').disabled = true;
      importData = null;
      importSource = '';
      preview.textContent = '';
      const file = target.files[0];
      if (!file) return;
      if (file.size > 20_000_000) throw Error('Choose a CSV under 20 MB.');
      const source = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      if (!target.isConnected || target.files[0] !== file || !modal.open) return;
      importData = parseAttendance(source);
      importSource = source;
      importPreview();
    }
    if (target.name === 'month') importPreview(target.value);
  } catch (error) {
    const preview = modal.open && document.querySelector('#import-preview');
    if (preview) preview.innerHTML = `<p class="form-error">${esc(error.message)}</p>`;
    else if (!modal.open) { tell(error.message, true); render(); }
  }
});
modal.addEventListener('submit', async event => {
  event.preventDefault();
  if (saving) return;
  const button = modal.querySelector('[type=submit]');
  const errorBox = modal.querySelector('.form-error[role=alert]');
  const returnToDate = page === 'detail' && modal.querySelector('#modal-title').textContent === 'Review attendance';
  button.disabled = true;
  errorBox.hidden = true;
  try {
    await formHandler(new FormData(event.target));
    modal.close();
    render();
    const dateButton = returnToDate && document.querySelector('.calendar-date[aria-pressed="true"]');
    (dateButton || document.querySelector('main')).focus({ preventScroll:true });
    if (printBatch) {
      document.documentElement.dataset.payslip = printBatch.format;
      await logoPaint;
      window.print();
    }
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
    errorBox.scrollIntoView({ block: 'nearest' });
  } finally { button.disabled = false; }
});

window.addEventListener('afterprint',() => {
  printBatch = null;
  delete document.documentElement.dataset.payslip;
  document.querySelector('.print-batch')?.remove();
});

try {
  if (sharedMode) {
    sharedAccount = await sharedRequest('/api/session');
    workspace = await sharedRequest('/api/workspace');
    render();
    trackExpiry();
  } else if (sampleOnly) {
    key = 'demo';
    workspace = initialSampleWorkspace();
    render();
  } else {
    db = await openStore();
    await switchWorkspace('live');
  }
} catch (error) {
  app.innerHTML = sharedMode ? `<main class="loading"><h1>Shared payroll is unavailable</h1><p>${esc(error.message)}</p>
    <a href="/shared">Open the company portal</a></main>` :
    `<main class="loading"><h1>Local storage could not open</h1><p>${esc(error.message)}. Open this address in a regular Chrome window with site storage enabled.</p></main>`;
}
