const main = document.querySelector('#signup-main');
const company = location.pathname === '/signup/company';
const search = new URLSearchParams(location.search);
const marketing = (location.hostname === '127.0.0.1' || location.hostname === 'localhost')
  ? 'http://127.0.0.1:4312/payroll/#payroll-plans'
  : 'https://pixelcraftlk.com/payroll/#plans';
const esc = value => String(value ?? '').replace(/[&<>"']/g,char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[char]);
const prices = new Intl.NumberFormat('en-LK');
const arrow = '<svg class="pc-arrow" viewBox="0 0 24 24" width="16" height="16" fill="none" aria-hidden="true"><path d="M7 17 17 7M7 7h10v10" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const planLink = (label = 'Change plan') => `<a class="pc-trial-link" href="${marketing}">${label}</a>`;
const selected = plan => `<div class="pc-plan-price"><div><p class="pc-kicker">SELECTED PLAN</p><strong>${esc(plan.name)}</strong></div>
    <div><strong>LKR ${prices.format(plan.price)}</strong><small> / month after activation</small></div></div>`;
const shell = (eyebrow, heading, description, content) => `<div class="pc-login-grid pc-trial-grid">
  <section class="pc-login-intro"><p class="pc-kicker"><span></span> ${eyebrow}</p>
    <h1 id="pc-trial-title">${heading}</h1><p>${description}</p>
    <div class="pc-proof"><span>7-day trial</span><span>No card required</span><span>No automatic charges</span></div></section>
  <section class="panel shared-auth pc-login-card pc-trial-card" aria-label="Trial setup">${content}</section></div>`;
async function api(path, payload) {
  const response = await fetch(path,payload ? { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(payload) } : {});
  const data = await response.json();
  if (!response.ok) throw Error(data.error);
  return data;
}
async function signup() {
  const options = await api('/api/signup/options');
  const queryPlans = search.getAll('plan');
  const plan = queryPlans.length === 1 ? options.plans.find(item => item.key === queryPlans[0]) : null;
  const error = new Map([
    ['restart','Google sign-in did not complete. Try again.'],
    ['existing','This email already has an account. Use your existing sign-in.'],
    ['choose','Choose a plan before creating your company.'],
    ['invite','This Google account is outside the restricted pilot. Use your invited account.'],
  ]).get(search.get('error')) ||
    (queryPlans.length && !plan ? 'That plan link isn’t valid. Choose a plan to continue.' : '');
  const alert = error ? `<p class="form-error" role="alert">${esc(error)}</p>` : '';
  if (!plan) {
    if (options.pilot) {
      main.innerHTML = shell('PIXELCRAFT PAYROLL · RESTRICTED PILOT','Choose your <em class="pc-script">plan.</em>',
        'Start a seven-day trial with an invited Google account and fictional attendance records.',`
        <div class="panel-body pc-trial-steps">${alert}<h2>Trial plans</h2>
          ${options.plans.map(item => `<a class="button" href="/signup?plan=${esc(item.key)}">${esc(item.name)} · Up to ${item.cap} employees</a>`).join('')}
          <a class="pc-trial-link" href="/shared">Already have an account? Sign in</a></div>`);
      return;
    }
    main.innerHTML = shell('PIXELCRAFT PAYROLL', 'Find your <em class="pc-script">plan.</em>',
      'Compare Starter, Growth and Business on the Payroll page, then come back with your chosen plan.', `
      <div class="panel-body pc-trial-steps">${alert}<h2>Choose a plan to begin</h2>
        <a class="button primary pc-cta" href="${marketing}">Compare plans ${arrow}</a>
        <a class="pc-trial-link" href="/shared">Already have an account? Sign in</a></div>`);
    return;
  }
  const next = options.google
    ? `<a class="button primary pc-cta" href="/auth/google/start?plan=${esc(plan.key)}">Continue with Google ${arrow}</a>`
    : `<p class="pc-trial-note" role="status">Google sign-in is not configured in this local preview.</p>
        <a class="button primary pc-cta" href="/shared">Sign in with a test account ${arrow}</a>`;
  main.innerHTML = shell('PIXELCRAFT PAYROLL', 'Start your <em class="pc-script">trial.</em>',
    'Your seven days begin when you create the workspace. After the trial, you can still view and download existing payroll.', `
    ${selected(plan)}<div class="panel-body pc-trial-steps">${alert}
      <h2>Continue to your workspace</h2><p>Up to ${esc(plan.cap)} employees on this plan.</p>
      ${options.pilot ? '<p class="pc-trial-note">Invited Google accounts only. Use fictional records during the pilot.</p>' : ''}
      ${next}<div class="pc-trial-links">${planLink()}<a class="pc-trial-link" href="${options.google ? '/shared' : '/sample'}">${options.google ? 'Already have an account? Sign in' : 'Explore sample payroll'}</a></div></div>`);
}
async function companyDetails() {
  const context = await api('/api/signup/context');
  main.innerHTML = shell('PIXELCRAFT PAYROLL · FINAL STEP', 'Make it <em class="pc-script">yours.</em>',
    'Name your company to open your payroll workspace and start the seven-day trial.', `
    ${selected(context.plan)}<form id="company-start" class="panel-body pc-trial-steps">
      <h2>Name your company</h2><p>Google account: <strong>${esc(context.email)}</strong></p>
      <label class="field"><span>Company name</span><input name="name" maxlength="120" autocomplete="organization" required autofocus></label>
      <p class="form-error" role="alert" hidden></p><button class="button primary pc-cta" type="submit">Create trial workspace ${arrow}</button>
      ${planLink()}</form>`);
}
document.addEventListener('submit',async event => {
  if (event.target.id !== 'company-start') return;
  event.preventDefault();
  const button = event.target.querySelector('button'), errorBox = event.target.querySelector('[role=alert]');
  if (button.disabled) return;
  button.disabled = true;
  errorBox.hidden = true;
  try {
    await api('/api/signup/finish',{ name:new FormData(event.target).get('name') });
    location.assign('/shared/payroll');
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
    button.disabled = false;
  }
});
try { await (company ? companyDetails() : signup()); }
catch (error) { main.innerHTML = shell('PIXELCRAFT PAYROLL', 'Trial signup <em class="pc-script">unavailable.</em>',
  'Return to Payroll to choose a plan or explore the sample workspace.', `<div class="panel-body pc-trial-steps"><p class="form-error" role="alert">${esc(error.message)}</p>
    ${planLink('Compare plans')}<a class="pc-trial-link" href="/sample">Explore sample payroll</a></div>`); }
