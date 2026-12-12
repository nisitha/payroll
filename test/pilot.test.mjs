import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { HEADER } from '../payroll.mjs';
import { pilotConfiguration } from '../pilot.mjs';
import { createAppServer } from '../server.mjs';
import { openShared } from '../shared.mjs';
import { DAY_MS } from '../trial.mjs';

const host = 'payroll.pixelcraftlk.com';
const origin = 'https://' + host;
const accounts = new Set(['alpha@example.test','beta@example.test']);

test('pilot config requires fixed HTTPS Google, explicit invitations and separate private paths', async () => {
  const root = await mkdtemp(join(tmpdir(),'pixelcraft-pilot-config-'));
  const data = join(root,'private-data'), backups = join(root,'private-backup');
  for (const path of [data,backups]) await mkdir(path,{ mode:0o700 });
  const env = { PIXELCRAFT_PILOT_DATA_DIR:data, PIXELCRAFT_PILOT_BACKUP_DIR:backups,
    PIXELCRAFT_PILOT_EMAILS:'Alpha@example.test, beta@example.test',
    SUNETH_GOOGLE_CALLBACK:origin + '/auth/google/callback', SUNETH_GOOGLE_CLIENT_ID:'synthetic-client',
    SUNETH_GOOGLE_CLIENT_SECRET:'synthetic-client-secret' };
  assert.deepEqual((await pilotConfiguration(env)).pilotEmails,accounts);
  await assert.rejects(pilotConfiguration({ ...env, SUNETH_GOOGLE_CLIENT_SECRET:'' }),/three Google/);
  await assert.rejects(pilotConfiguration({ ...env, SUNETH_GOOGLE_CALLBACK:'http://127.0.0.1/auth/google/callback' }),/exact pilot/);
  await assert.rejects(pilotConfiguration({ ...env, PIXELCRAFT_PILOT_EMAILS:'' }),/invited/);
  await assert.rejects(pilotConfiguration({ ...env, PIXELCRAFT_PILOT_BACKUP_DIR:data }),/separate/);
  await assert.rejects(pilotConfiguration({ ...env, SUNETH_SHARED_TEST_DB:join(data,'old.sqlite') }),/local test database/);
});

test('restricted pilot HTTP flow keeps two fictional companies isolated through expiry, restart and restore', async t => {
  const folder = await mkdtemp(join(tmpdir(),'pixelcraft-pilot-flow-'));
  const file = join(folder,'pilot.sqlite');
  const local = join(folder,'legacy.sqlite');
  openShared(local).close();
  const start = Date.parse('2026-12-07T00:00:00Z');
  let time = start;
  const google = { origin, authorize:({ state }) => 'https://accounts.google.com/fixture?state=' + state,
    async exchange({ code, nonce, verifier }) {
      assert.match(nonce,/^[A-Za-z0-9_-]{43}$/);
      assert.match(verifier,/^[A-Za-z0-9_-]{43}$/);
      return { issuer:'https://accounts.google.com',subject:'fixture-' + code,email:code + '@example.test' };
    } };
  const options = { google, now:() => new Date(time), pilotEmails:accounts };
  assert.throws(() => openShared(local,options),/requires a new database/);
  const launch = async (database, flags = options) => {
    const service = openShared(database,flags);
    const server = createAppServer(service,origin,{ pilot:true });
    server.listen(0,'127.0.0.1'); await once(server,'listening');
    t.after(() => { server.close(); service.close(); });
    const request = (path, { method='GET', data, cookie, proxy='https', from=origin, hostname=host } = {}) =>
      new Promise((resolve,reject) => {
        const client = httpRequest({ hostname:'127.0.0.1',port:server.address().port,path,method,
          headers:{ Host:hostname, 'X-Forwarded-Proto':proxy, Origin:from,
            ...(data ? { 'Content-Type':'application/json' } : {}), ...(cookie ? { Cookie:cookie } : {}) } },async response => {
          try {
            const chunks = [];
            for await (const chunk of response) chunks.push(chunk);
            const text = Buffer.concat(chunks).toString();
            resolve({ status:response.statusCode, location:response.headers.location,cookies:response.headers['set-cookie'] || [],
              data:response.headers['content-type']?.includes('json') ? JSON.parse(text) : text });
          } catch (error) { reject(error); }
        });
        client.on('error',reject);
        client.end(data ? JSON.stringify(data) : undefined);
      });
    return { request,service };
  };
  const identify = (result,name) => {
    const cookie = result.cookies.find(line => line.startsWith(`__Host-pixelcraft_${name}=`) && !line.includes('Max-Age=0'));
    assert.match(cookie,/Path=\/; HttpOnly; SameSite=(Strict|Lax); Max-Age=\d+; Secure$/);
    return cookie.split(';')[0];
  };
  const begin = async (request,plan) => {
    const entry = await request('/auth/google/start?' + (plan ? 'plan=' + plan : 'return=1'));
    assert.equal(entry.status,303);
    return { state:new URL(entry.location).searchParams.get('state'),cookie:identify(entry,'google') };
  };
  const finishGoogle = (request, flow, code) => request(`/auth/google/callback?state=${flow.state}&code=${code}`,{ cookie:flow.cookie });
  const create = (request, result, name) => request('/api/signup/finish',{ method:'POST',data:{ name },cookie:identify(result,'signup') });
  const records = ids => [HEADER,...ids.flatMap(id => ['08:30:00,IN','17:30:00,OUT'].map(punch =>
    `Fixture ${id},${id},demo,2026-11-02,${punch},1,0,0,0,1`))].join('\n');
  const upload = (request,cookie,ids,revision = 0) => request('/api/workspace/import',{ method:'POST',cookie,
    data:{ csv:records(ids), month:'', basic:3500000,revision } });

  const { request,service } = await launch(file);
  assert.equal((await request('/signup?plan=starter')).status,200);
  assert.equal((await request('/shared',{ proxy:'http' })).status,403);
  assert.equal((await request('/shared',{ hostname:'example.test' })).status,403);
  assert.equal((await request('/platform')).status,404);
  assert.equal((await request('/api/sign-in',{ method:'POST', data:{ email:'alpha@example.test' } })).status,404);
  assert.equal((await request('/api/signup/options')).data.pilot,true);
  assert.equal((await finishGoogle(request,await begin(request,'business'),'outside')).location,'/signup?error=invite');
  assert.equal((await request('/api/workspace')).status,401);

  const pending = await begin(request,'starter');
  const { request: restarted } = await launch(file);
  const proof = await finishGoogle(restarted,pending,'alpha');
  assert.equal(proof.location,'/signup/company');
  assert.equal((await finishGoogle(request,pending,'alpha')).location,'/signup?error=restart');
  const primary = await create(request,proof,'Synthetic Alpha');
  const duplicate = await create(restarted,proof,'Synthetic duplicate');
  assert.equal(duplicate.data.tenantId,primary.data.tenantId);
  const other = await create(request,await finishGoogle(request,await begin(request,'growth'),'beta'),'Synthetic Beta');
  assert.notEqual(other.data.tenantId,primary.data.tenantId);
  assert.equal(primary.data.entitlement.cap,10);
  assert.equal(other.data.entitlement.cap,25);
  const alpha = identify(primary,'session'), beta = identify(other,'session');
  assert.equal((await request('/api/reports',{ cookie:alpha })).status,403);
  assert.equal((await request('/api/reports',{ cookie:beta })).status,200);
  assert.equal((await request('/api/company/members',{ cookie:beta })).status,404);
  assert.equal((await upload(request,alpha,Array.from({ length:11 },(_,i) => 'excess-' + i))).status,409);
  assert.equal((await upload(request,alpha,['001'])).status,200);
  assert.equal((await upload(restarted,beta,['002'])).status,200);
  const read = (target,cookie) => target('/api/workspace',{ cookie });
  assert.deepEqual(Object.keys((await read(request,alpha)).data.roster),['001']);
  assert.deepEqual(Object.keys((await read(request,beta)).data.roster),['002']);

  const saved = await service.verifiedBackup(join(folder,'backup'));
  const { request: restored } = await launch(saved);
  assert.equal((await read(restored,alpha)).status,401);
  assert.equal((await request('/api/signup/context',{ cookie:identify(proof,'signup') })).status,200);
  assert.equal((await restored('/api/signup/context',{ cookie:identify(proof,'signup') })).status,401);
  const restoredAlpha = identify(await finishGoogle(restored,await begin(restored),'alpha'),'session');
  const restoredBeta = identify(await finishGoogle(restored,await begin(restored),'beta'),'session');
  assert.deepEqual((await read(restored,restoredAlpha)).data,(await read(request,alpha)).data);
  assert.deepEqual((await read(restored,restoredBeta)).data,(await read(request,beta)).data);

  time = start + 7 * DAY_MS - 1;
  const returning = identify(await finishGoogle(request,await begin(request),'alpha'),'session');
  assert.equal((await request('/api/session',{ cookie:returning })).data.entitlement.status,'trial');
  time += 1;
  assert.equal((await request('/api/session',{ cookie:returning })).data.entitlement.status,'expired');
  assert.equal((await upload(request,returning,['003'],1)).status,403);
  assert.deepEqual(Object.keys((await read(request,returning)).data.roster),['001']);
  const { request: afterRemoval } = await launch(file,{ ...options, pilotEmails:new Set(['beta@example.test']) });
  assert.equal((await read(afterRemoval,returning)).status,401);
});
