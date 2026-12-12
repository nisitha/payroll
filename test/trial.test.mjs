import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppServer } from '../server.mjs';
import { openShared } from '../shared.mjs';
import { HEADER, addManualPunch, approve, parseAttendance, planAttendanceImport, applyAttendanceImport } from '../payroll.mjs';
import { DAY_MS, googleFromEnvironment, verifyGoogleIdToken } from '../trial.mjs';

test('Google signature, key, verified email, nonce, time, issuer and client are checked', () => {
  const pair = generateKeyPairSync('rsa',{ modulusLength:2048 }), key = pair.publicKey.export({ format:'jwk' });
  const now = 1_800_000_000_000;
  const base = { iss:'https://accounts.google.com',aud:'client',nonce:'bound',sub:'verified-subject',
    email:'sample@example.test',email_verified:true,iat:now/1000 - 2,exp:now/1000 + 60 };
  const jwt = (claims, header = { alg:'RS256',kid:'known' }) => {
    const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    const signed = encode(header) + '.' + encode(claims);
    return signed + '.' + sign('RSA-SHA256',Buffer.from(signed),pair.privateKey).toString('base64url');
  };
  const keys = [{ ...key,kid:'known',use:'sig',alg:'RS256' }];
  const verify = token => verifyGoogleIdToken(token,keys,{ clientId:'client',nonce:'bound',now });
  assert.equal(verify(jwt(base)).subject,'verified-subject');
  for (const row of [{ nonce:'other' },{ aud:'other' },{ azp:'other' },{ iss:'other' },
    { email_verified:false },{ exp:now/1000 },{ iat:now/1000 + 70 },{ sub:'' }]) {
    assert.throws(() => verify(jwt({ ...base,...row })),/could not be verified/);
  }
  assert.throws(() => verify(jwt(base,{ alg:'none',kid:'known' })));
  assert.throws(() => verify(jwt(base,{ alg:'RS256',kid:'unknown' })));
  const token = jwt(base);
  assert.throws(() => verify(token.slice(0,-4) + 'AAAA'));
  assert.equal(googleFromEnvironment({}),null);
  assert.throws(() => googleFromEnvironment({ SUNETH_GOOGLE_CLIENT_ID:'client',SUNETH_GOOGLE_CLIENT_SECRET:'secret',
    SUNETH_GOOGLE_CALLBACK:'http://not-loopback.test/auth/google/callback' }));
  const provider = googleFromEnvironment({ SUNETH_GOOGLE_CLIENT_ID:'client',SUNETH_GOOGLE_CLIENT_SECRET:'secret',
    SUNETH_GOOGLE_CALLBACK:'http://127.0.0.1:4185/auth/google/callback' });
  const request = new URL(provider.authorize({ state:'s',nonce:'n',verifier:'v' }));
  assert.equal(request.searchParams.get('scope'),'openid email');
  assert.equal(request.searchParams.get('code_challenge_method'),'S256');
  assert.equal(request.searchParams.get('redirect_uri'),'http://127.0.0.1:4185/auth/google/callback');
});

const month = '2026-11';
const csv = ids => [HEADER,...ids.flatMap(id => [
  'Synthetic ' + id + ',' + id + ',card,2026-11-02,08:30:00,IN,1,0,0,0,1',
  'Synthetic ' + id + ',' + id + ',card,2026-11-02,17:30:00,OUT,1,0,0,0,2',
])].join('\n');
const fixture = {
  alpha:{ issuer:'https://accounts.google.com',subject:'oidc-alpha',email:'alpha@example.test' },
  alphaChanged:{ issuer:'https://accounts.google.com',subject:'oidc-alpha',email:'different@example.test' },
  beta:{ issuer:'https://accounts.google.com',subject:'oidc-beta',email:'beta@example.test' },
  collision:{ issuer:'https://accounts.google.com',subject:'unrelated',email:'admin@example.test' },
};

test('trial signup, direct gates, cap, exact expiry, tenant isolation, activation and membership', async t => {
  const folder = await mkdtemp(join(tmpdir(),'suneth-synthetic-trial-'));
  const started = Date.parse('2026-12-07T10:12:34.789Z');
  let time = started;
  const service = openShared(join(folder,'trial.sqlite'),{ now:() => new Date(time),google:{
    authorize({ state }) { return '/fixture?state=' + state; },
    async exchange({ code,nonce,verifier }) {
      assert.match(nonce,/^[A-Za-z0-9_-]{43}$/);
      assert.match(verifier,/^[A-Za-z0-9_-]{43}$/);
      if (!fixture[code]) throw Error('Unknown synthetic code');
      return { ...fixture[code] };
    },
  }});
  service.addAccount({ email:'admin@example.test',password:'Long synthetic admin password',role:'platform-admin' });
  const server = createAppServer(service);
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(() => { server.close(); service.close(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const ask = async (path,{ method='GET',body,cookie,origin=base } = {}) => {
    const reply = await fetch(base + path,{ method, redirect:'manual', headers:{ Origin:origin,
      ...(cookie ? { Cookie:cookie } : {}), ...(body ? { 'Content-Type':'application/json' } : {}) },
      ...(body ? { body:JSON.stringify(body) } : {}) });
    return { status:reply.status, location:reply.headers.get('location'), cookies:reply.headers.getSetCookie(),
      data:reply.headers.get('content-type')?.includes('json') ? await reply.json() : null };
  };
  const getCookie = (result,name) => result.cookies.find(line => line.startsWith(name + '=')).split(';')[0];
  const begin = async (query,code) => {
    const start = await ask('/auth/google/start?' + query);
    assert.equal(start.status,303);
    const state = new URL(start.location,base).searchParams.get('state');
    const cookie = getCookie(start,'suneth_google_flow');
    const callback = '/auth/google/callback?state=' + state + '&code=' + code;
    assert.equal((await ask(callback)).location,'/signup?error=restart');
    const result = await ask(callback,{cookie});
    assert.equal((await ask(callback,{cookie})).location,'/signup?error=restart');
    return result;
  };
  const make = (cookie,name) => ask('/api/signup/finish',{ method:'POST', cookie,body:{ name } });
  const signIn = async (email,password) => getCookie(await ask('/api/sign-in',{ method:'POST',body:{email,password} }),'suneth_trial_session');
  const asOwner = result => getCookie(result,'suneth_trial_session');
  assert.equal((await ask('/auth/google/start?plan=enterprise')).status,400);
  assert.equal((await ask('/auth/google/start?plan=starter&plan=growth')).status,400);
  assert.equal((await begin('plan=starter','collision')).location,'/signup?error=existing');
  const alpha = await begin('plan=starter','alpha');
  assert.equal(alpha.location,'/signup/company');
  const alphaProof = getCookie(alpha,'suneth_signup_proof');
  assert.equal((await ask('/api/signup/finish',{ method:'POST',cookie:alphaProof,origin:'http://localhost:9999',body:{name:'Wrong'} })).status,403);
  const [primary,duplicate] = await Promise.all([make(alphaProof,'Alpha Company'),make(alphaProof,'Renamed retry')]);
  assert.equal(primary.status,200);
  assert.equal(duplicate.data.tenantId,primary.data.tenantId);
  assert.equal(primary.data.entitlement.startedAt,new Date(started).toISOString());
  assert.equal(primary.data.entitlement.expiresAt,new Date(started + 7 * DAY_MS).toISOString());
  assert.equal(primary.data.entitlement.cap,10);
  let owner = asOwner(primary);
  const beta = await make(getCookie(await begin('plan=growth','beta'),'suneth_signup_proof'),'Beta Company');
  const second = asOwner(beta);
  assert.notEqual(beta.data.tenantId,primary.data.tenantId);
  assert.equal(beta.data.entitlement.cap,25);
  assert.equal((await ask('/api/reports',{cookie:owner})).status,403);
  assert.equal((await ask('/api/company/members',{cookie:owner})).status,403);
  assert.equal((await ask('/api/reports',{cookie:second})).status,200);
  assert.equal((await ask('/api/company/members',{cookie:second})).status,403);

  const empty = (await ask('/api/workspace',{cookie:owner})).data;
  const forged = applyAttendanceImport(empty,planAttendanceImport(parseAttendance(csv(['01'])),empty),3500000).workspace;
  const put = (cookie,state) => ask('/api/workspace',{ method:'PUT',cookie,body:state });
  const upload = (cookie,document,revision = 0) => ask('/api/workspace/import',{ method:'POST',cookie,body:{ csv:document,month:'',basic:3500000,revision } });
  assert.equal((await put(owner,{...forged,revision:1})).status,403);
  assert.equal((await upload(owner,csv(Array.from({length:11},(_,i) => 'id' + i)))).status,409);
  const imported = await upload(owner,csv(['01']));
  assert.equal(imported.status,200,imported.data.error);
  assert.deepEqual(Object.keys((await ask('/api/workspace',{cookie:second})).data.months),[]);
  assert.equal((await upload(second,csv(Array.from({length:26},(_,i) => 'growth' + i)))).status,409);
  const growthManual = addManualPunch((await ask('/api/workspace',{cookie:second})).data,
    { id:'G1',name:'Growth Worker',date:'2026-11-02',direction:'IN',time:'08:30',reason:'Synthetic test' });
  assert.equal((await put(second,{ ...growthManual,revision:1 })).status,200);
  const manual = addManualPunch(imported.data.workspace,{ id:'01',name:'Synthetic 01',date:'2026-11-02',direction:'IN',time:'08:30',reason:'Test' });
  assert.equal((await put(owner,{...manual,revision:2})).status,403);
  const salt = { ...structuredClone(imported.data.workspace),revision:2 };
  salt.months[month].reviews = { '01':{ '2026-11-03':{ start:30600,end:63000,break:60,source:'Manual review',reason:'Bypass' } } };
  assert.equal((await put(owner,salt)).status,403);
  const verified = imported.data.workspace;
  verified.months[month].rulesConfirmed = true;
  const stored = await put(owner,{ ...verified,revision:2 });
  assert.equal(stored.status,200,stored.data.error);
  stored.data.months[month] = approve(stored.data.months[month],stored.data.months[month].roster);
  const approved = await put(owner,{ ...stored.data,revision:3 });
  assert.equal(approved.status,200,approved.data.error);

  time = started + 7 * DAY_MS - 1;
  owner = asOwner(await begin('plan=business','alphaChanged'));
  assert.equal((await ask('/api/session',{cookie:owner})).data.entitlement.status,'trial');
  assert.equal((await ask('/api/session',{cookie:owner})).data.entitlement.name,'Starter');
  time++;
  assert.equal((await ask('/api/session',{cookie:owner})).data.entitlement.status,'expired');
  assert.equal((await upload(owner,csv(['01']),3)).status,403);
  assert.equal((await put(owner,{ ...approved.data,revision:4 })).status,403);
  assert.equal((await ask('/api/workspace',{cookie:owner})).data.months[month].snapshot.result.people[0].pay.basic,3500000);
  assert.equal((await ask('/api/company/upgrade',{ method:'POST',cookie:owner,body:{plan:'business'} })).status,200);
  const platform = await signIn('admin@example.test','Long synthetic admin password');
  const metadata = (await ask('/api/platform/tenants',{cookie:platform})).data;
  assert.equal(metadata.length,2);
  const tenant = metadata.find(record=>record.id === primary.data.tenantId);
  assert.equal(tenant.subscription.requestedPlan,'business');
  const activation = await ask('/api/platform/tenants/' + tenant.id + '/activate',{ method:'POST',cookie:platform,
    body:{ plan:'business',revision:tenant.revision,confirm:true,reason:'Synthetic manual activation' } });
  assert.equal(activation.status,200,activation.data.error);
  assert.equal(activation.data.subscription.cap,50);
  const paid = await ask('/api/workspace',{cookie:owner});
  assert.deepEqual(paid.data.months,approved.data.months);
  const tooMany = await ask('/api/workspace/import',{method:'POST',cookie:owner,body:{
    csv:csv(Array.from({length:50},(_,i) => 'business' + i)).replaceAll('2026-11-02','2026-10-01'),
    month:'',basic:null,revision:paid.data.revision }});
  assert.equal(tooMany.status,409);
  const membership = await ask('/api/company/members',{method:'POST',cookie:owner,body:{ email:'employee@example.test',
    password:'Synthetic employee password',role:'employee',employeeId:'01' }});
  assert.equal(membership.status,201,membership.data.error);
  const employee = await signIn('employee@example.test','Synthetic employee password');
  assert.equal((await ask('/api/slips',{cookie:employee})).data[0].id,'01');
  assert.equal((await ask('/api/workspace',{cookie:employee})).status,403);
  assert.equal((await ask('/api/company/upgrade',{method:'POST',cookie:employee,body:{plan:'business'}})).status,403);
});
