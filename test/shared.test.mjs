import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { openShared } from '../shared.mjs';
import { addManualPunch, approve } from '../payroll.mjs';

async function connect(service) {
  const server = createServer((req,res) => service.handle(req,res,'http://127.0.0.1:' + server.address().port));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  return {
    close:() => new Promise(resolve => server.close(resolve)),
    async ask(path, { method='GET', payload, cookie, origin=url } = {}) {
      const reply = await fetch(url + path,{ method, headers:{ 'Content-Type':'application/json', Origin:origin,
        ...(cookie ? { Cookie:cookie } : {}) }, body:payload ? JSON.stringify(payload) : undefined });
      return { status:reply.status,data:await reply.json(),cookie:reply.headers.get('set-cookie')?.split(';')[0] };
    },
  };
}

const password = 'Only synthetic test password';
const month = '2026-11';
const tenantInput = name => ({ name,plan:'Starter',staffLimit:1,effectiveOn:'2026-12-01',management:'trial',renewalOn:'2027-01-01' });
function prepared(state,id,name,basic) {
  for (const [direction,time] of [['IN','08:30'],['OUT','19:00']]) {
    state = addManualPunch(state,{ id,name,date:'2026-11-03',time,direction,reason:'Synthetic evidence' });
  }
  state.months[month].roster[id] = { basic, allowance:0, shift:{} };
  state.months[month].rulesConfirmed = true;
  return state;
}

test('shared service enforces server-side role, tenant, staff limit, approved records and backup restore boundaries', async t => {
  const work = resolve('work');
  await mkdir(work,{ recursive:true });
  const folder = await mkdtemp(join(work,'shared-test-'));
  let date = new Date('2026-12-07T00:00:00Z');
  const options = { now:() => date };
  const service = openShared(join(folder,'test.sqlite'),options);
  const api = await connect(service);
  t.after(async () => { await api.close(); service.close(); });
  const a = service.createTenant(tenantInput('Synthetic Alpha'),'test');
  const b = service.createTenant(tenantInput('Synthetic Beta'),'test');
  const account = (user,role,tenantId = null,employeeId = null) =>
    service.addAccount({ email:user + '@example.test',password,role,tenantId,employeeId });
  account('platform','platform-admin');
  account('owner-a','owner',a.id);
  account('admin-a','admin',a.id);
  account('staff-a','payroll',a.id);
  account('employee-a','employee',a.id,'009');
  account('owner-b','owner',b.id);
  account('employee-b','employee',b.id,'009');
  assert.throws(() => account('limit','employee',a.id,'010'),/staff limit/);
  const login = async (user,host = api) => {
    const result = await host.ask('/api/sign-in',{ method:'POST',payload:{ email:user + '@example.test',password } });
    assert.equal(result.status,200);
    return result.cookie;
  };
  assert.equal((await api.ask('/api/workspace')).status,401);
  assert.equal((await api.ask('/api/sign-in',{ method:'POST',origin:'null',payload:{ email:'platform@example.test',password } })).status,403);
  const platform = await login('platform');
  const owner = await login('owner-a');
  const admin = await login('admin-a');
  const staff = await login('staff-a');
  const employee = await login('employee-a');
  const tenantB = await login('owner-b');
  const employeeB = await login('employee-b');
  assert.equal((await api.ask('/api/workspace',{ cookie:platform })).status,403);
  assert.equal((await api.ask('/api/platform/tenants',{ cookie:owner })).status,403);
  assert.equal((await api.ask('/api/workspace',{ cookie:employee })).status,403);
  assert.equal((await api.ask('/api/company/history',{ cookie:employee })).status,403);

  const alpha = prepared((await api.ask('/api/workspace',{ cookie:staff })).data,'009','Synthetic Alpha Worker',5500000);
  const extra = prepared(structuredClone(alpha),'010','Extra Worker',3500000);
  extra.revision = 1;
  assert.equal((await api.ask('/api/workspace',{ method:'PUT',cookie:owner,payload:extra })).status,409);
  alpha.revision = 1;
  const stored = await api.ask('/api/workspace',{ method:'PUT',cookie:staff,payload:alpha });
  assert.equal(stored.status,200,stored.data.error);
  assert.equal((await api.ask('/api/workspace',{ method:'PUT',cookie:admin,payload:alpha })).status,409);
  assert.deepEqual((await api.ask('/api/slips',{ cookie:employee })).data,[]);
  const beta = prepared((await api.ask('/api/workspace',{ cookie:tenantB })).data,'009','Synthetic Beta Worker',8300000);
  beta.revision = 1;
  assert.equal((await api.ask('/api/workspace',{ method:'PUT',cookie:tenantB,payload:beta })).status,200);

  const request = structuredClone(stored.data);
  request.revision = 2;
  request.months[month] = approve(request.months[month],request.months[month].roster);
  request.months[month].snapshot.result.people[0].pay.net = 1;
  assert.equal((await api.ask('/api/workspace',{ method:'PUT',cookie:staff,payload:request })).status,403);
  const accepted = await api.ask('/api/workspace',{ method:'PUT',cookie:admin,payload:request });
  assert.equal(accepted.status,200,accepted.data.error);
  assert.notEqual(accepted.data.months[month].snapshot.result.people[0].pay.net,1);
  const statements = await api.ask('/api/slips?tenant=' + b.id + '&employee=other',{ cookie:employee });
  assert.deepEqual(statements.data.map(slip => slip.name),['Synthetic Alpha Worker']);
  assert.equal('employerETF' in statements.data[0].pay,false);
  assert.equal('days' in statements.data[0],false);
  assert.deepEqual((await api.ask('/api/slips',{ cookie:employeeB })).data,[]);
  assert.match(JSON.stringify((await api.ask('/api/workspace',{ cookie:tenantB })).data),/Synthetic Beta Worker/);
  assert.doesNotMatch(JSON.stringify((await api.ask('/api/platform/tenants',{ cookie:platform })).data),/Worker|5500000|payroll/);
  const reedit = structuredClone(accepted.data);
  reedit.months[month].snapshot.result.people[0].pay.net = 1;
  reedit.revision = 3;
  assert.equal((await api.ask('/api/workspace',{ method:'PUT',cookie:owner,payload:reedit })).status,409);

  const metadata = (await api.ask('/api/platform/tenants',{ cookie:platform })).data.find(row => row.id === a.id);
  const change = { ...tenantInput(a.name),plan:'Growth',effectiveOn:'2026-12-09', staffLimit:4, access:'suspended',
    revision:metadata.revision,reason:'Synthetic access review' };
  const route = '/api/platform/tenants/' + a.id;
  assert.equal((await api.ask(route,{ method:'PUT',cookie:platform,payload:change })).status,400);
  const suspended = await api.ask(route,{ method:'PUT',cookie:platform,payload:{ ...change,confirm:true } });
  assert.equal(suspended.status,200,suspended.data.error);
  assert.equal((await api.ask('/api/workspace',{ cookie:owner })).status,401);
  assert.equal((await api.ask('/api/workspace',{ cookie:tenantB })).status,200);
  const history = await api.ask(route + '/history',{ cookie:platform });
  assert.match(JSON.stringify(history.data),/Plan scheduled/);
  assert.doesNotMatch(JSON.stringify(history.data),/Worker|5500000/);

  date = new Date('2026-12-10T00:00:00Z');
  const freshPlatform = await login('platform');
  const transitions = (await api.ask('/api/platform/tenants',{ cookie:freshPlatform })).data.find(row => row.id === a.id);
  assert.equal(transitions.plan,'Growth');
  assert.equal(transitions.staff_limit,4);
  await api.ask(route,{ method:'PUT',cookie:freshPlatform,payload:{ ...change,access:'active',confirm:true,revision:transitions.revision } });

  const saved = await service.verifiedBackup(join(folder,'backups'));
  const recovered = openShared(saved,options);
  const restored = await connect(recovered);
  t.after(async () => { await restored.close(); recovered.close(); });
  assert.equal((await restored.ask('/api/platform/tenants',{ cookie:freshPlatform })).status,401);
  assert.deepEqual((await restored.ask('/api/slips',{ cookie:await login('employee-a',restored) })).data,statements.data);
});
