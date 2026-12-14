const project = Deno.env.get('SUPABASE_URL')!;
const adminKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const publicKey = Deno.env.get('SUPABASE_ANON_KEY')!;

async function employeeAlias(company: string, jobId: string) {
  const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([company,jobId])));
  const hex = Array.from(new Uint8Array(bytes),byte => byte.toString(16).padStart(2,'0')).join('');
  return `${hex.slice(0,60)}@payroll.invalid`;
}

function post(path: string, body: unknown, key = publicKey, token = key) {
  return fetch(project + path,{ method:'POST',headers:{
    apikey:key,Authorization:`Bearer ${token}`,'Content-Type':'application/json',
  },body:JSON.stringify(body) });
}

Deno.serve(async request => {
  const origin = request.headers.get('origin') || '';
  const allowed = origin === 'https://nisitha.github.io' || /^http:\/\/127\.0\.0\.1:\d+$/.test(origin);
  const headers = {
    'Access-Control-Allow-Origin':allowed ? origin : 'null',
    'Access-Control-Allow-Headers':'content-type, apikey, authorization',
    'Access-Control-Allow-Methods':'POST, OPTIONS',
    'Cache-Control':'no-store',
    'Vary':'Origin',
  };
  const reply = (body: unknown,status = 200) => Response.json(body,{ status,headers });
  if (request.method === 'OPTIONS' && allowed) return new Response(null,{ status:204,headers });
  if (!allowed || request.method !== 'POST') return reply({ error:'Request not allowed.' },403);
  try {
    const input = await request.text();
    if (input.length > 2048) return reply({ error:'Request is too large.' },413);
    const { code,password } = JSON.parse(input);
    if (typeof code !== 'string' || !/^[a-f0-9]{32}$/i.test(code) ||
      typeof password !== 'string' || password.length < 12 || new TextEncoder().encode(password).length > 72) {
      return reply({ error:'Enter a valid Register Number and a password of 12 to 72 characters.' },400);
    }
    const source = await post('/rest/v1/rpc/payroll_registration_identity',{ registration_code:code },adminKey);
    if (!source.ok) return reply({ error:'Registration is temporarily unavailable.' },503);
    const [employee] = await source.json();
    if (!employee) return reply({ error:'That Register Number has expired or was already used.' },400);

    const email = await employeeAlias(employee.company_id,employee.job_id);
    const created = await post('/auth/v1/admin/users',{ email,password,email_confirm:true,app_metadata:{ payroll_employee:true } },adminKey);
    const newUser = created.ok ? await created.json() : null;
    const signedIn = await post('/auth/v1/token?grant_type=password',{ email,password });
    if (!signedIn.ok) return reply({ error:'Registration could not be completed. Try again with the same password.' },409);
    const session = await signedIn.json();
    if (session.user?.app_metadata?.payroll_employee !== true || newUser && newUser.id !== session.user.id) {
      return reply({ error:'Registration could not be completed.' },409);
    }
    const claimed = await post('/rest/v1/rpc/claim_payroll_registration',{ registration_code:code },publicKey,session.access_token);
    if (!claimed.ok) return reply({ error:'Registration is temporarily unavailable. Retry with the same password.' },503);
    if (!await claimed.json()) {
      const existing = await fetch(project + '/rest/v1/payroll_employees?' + new URLSearchParams({
        select:'job_id',company_id:'eq.' + employee.company_id,user_id:'eq.' + session.user.id,
      }),{ headers:{ apikey:publicKey,Authorization:`Bearer ${session.access_token}` } });
      if (!existing.ok || !(await existing.json()).some((record: { job_id: string }) => record.job_id === employee.job_id)) {
        return reply({ error:'That Register Number is no longer available.' },409);
      }
    }
    return reply({ company:employee.company_id, jobId:employee.job_id });
  } catch {
    return reply({ error:'Registration is temporarily unavailable.' },503);
  }
});
