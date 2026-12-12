import { createHash, createPublicKey, verify } from 'node:crypto';

export const DAY_MS = 86_400_000;
export const PLAN = Object.freeze({
  starter:Object.freeze({ key:'starter', name:'Starter', price:2000, cap:10, advanced:false, members:false }),
  growth:Object.freeze({ key:'growth', name:'Growth', price:4000, cap:25, advanced:true, members:false }),
  business:Object.freeze({ key:'business', name:'Business', price:6500, cap:50, advanced:true, members:true }),
});
export const planByKey = key => Object.hasOwn(PLAN,key) ? PLAN[key] : undefined;
export const planByName = name => Object.values(PLAN).find(plan => plan.name === name);
export const rankPlan = name => Object.values(PLAN).findIndex(plan => plan.name === name);
const ISSUER = 'https://accounts.google.com';
const AUTHORIZE = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const JWKS = 'https://www.googleapis.com/oauth2/v3/certs';
const b64 = /^[A-Za-z0-9_-]+$/;
const verifiedMail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const reject = () => { throw Error('Google authentication could not be verified. Start again.'); };
export const pkce = verifier => createHash('sha256').update(verifier).digest('base64url');

export function verifyGoogleIdToken(token, keys, { clientId, nonce, now = Date.now() }) {
  if (typeof token !== 'string' || token.length > 16000) reject();
  const parts = token.split('.');
  if (parts.length !== 3 || !parts.every(part => b64.test(part))) reject();
  let header, claims;
  try {
    header = JSON.parse(Buffer.from(parts[0],'base64url'));
    claims = JSON.parse(Buffer.from(parts[1],'base64url'));
  } catch { reject(); }
  if (header?.alg !== 'RS256' || header.crit != null || typeof header.kid !== 'string' || header.kid.length > 160 ||
    !claims || typeof claims !== 'object' || Array.isArray(claims)) reject();
  const matches = Array.isArray(keys) ? keys.filter(key => key?.kid === header.kid && key.kty === 'RSA' &&
    (key.use == null || key.use === 'sig') && (key.alg == null || key.alg === 'RS256')) : [];
  if (matches.length !== 1) reject();
  let valid = false;
  try { valid = verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]),
    createPublicKey({ key:matches[0],format:'jwk' }), Buffer.from(parts[2],'base64url')); } catch {}
  if (!valid) reject();
  const time = Math.floor(now / 1000);
  if (![ISSUER,'accounts.google.com'].includes(claims.iss) || claims.aud !== clientId ||
    claims.azp != null && claims.azp !== clientId || typeof nonce !== 'string' || !nonce || claims.nonce !== nonce ||
    !Number.isSafeInteger(claims.iat) || !Number.isSafeInteger(claims.exp) || claims.iat > time + 60 ||
    time - claims.iat > 600 || claims.exp <= time || claims.exp <= claims.iat ||
    claims.nbf != null && (!Number.isSafeInteger(claims.nbf) || claims.nbf > time + 60) ||
    typeof claims.sub !== 'string' || !/^[!-~]{1,255}$/.test(claims.sub) ||
    typeof claims.email !== 'string' || claims.email.length > 200 || !verifiedMail.test(claims.email) ||
    claims.email_verified !== true && claims.email_verified !== 'true') reject();
  return { issuer:ISSUER, subject:claims.sub, email:claims.email.toLowerCase() };
}

export function googleFromEnvironment(env = process.env, fetcher = globalThis.fetch) {
  const { SUNETH_GOOGLE_CLIENT_ID:clientId, SUNETH_GOOGLE_CLIENT_SECRET:secret,
    SUNETH_GOOGLE_CALLBACK:callback } = env;
  if (!clientId && !secret && !callback) return null;
  if (!clientId || !secret || !callback) throw Error('Configure all three Google sign-in settings together.');
  const url = new URL(callback);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/auth/google/callback' ||
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1'))) {
    throw Error('Configure a fixed HTTPS Google callback, or an HTTP 127.0.0.1 callback for local testing.');
  }
  let cachedKeys = [], fetchedAt = 0;
  async function keysFor(token) {
    let kid;
    try { kid = JSON.parse(Buffer.from(token.split('.')[0],'base64url')).kid; } catch { reject(); }
    if (Date.now() - fetchedAt < 300000 && cachedKeys.some(key => key.kid === kid)) return cachedKeys;
    const response = await fetcher(JWKS,{ redirect:'error',signal:AbortSignal.timeout(8000) });
    if (!response.ok) reject();
    const keys = (await response.json()).keys;
    if (!Array.isArray(keys)) reject();
    fetchedAt = Date.now();
    cachedKeys = keys;
    return keys;
  }
  return {
    origin:url.origin,
    authorize({ state,nonce,verifier }) {
      const location = new URL(AUTHORIZE);
      location.search = new URLSearchParams({ client_id:clientId,redirect_uri:callback,
        response_type:'code',scope:'openid email',state,nonce,
        code_challenge:pkce(verifier),code_challenge_method:'S256' });
      return location.href;
    },
    async exchange({ code,nonce,verifier,now }) {
      const response = await fetcher(TOKEN,{ method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
        headers:{ 'Content-Type':'application/x-www-form-urlencoded' },
        body:new URLSearchParams({ grant_type:'authorization_code',code,client_id:clientId,
          client_secret:secret,redirect_uri:callback,code_verifier:verifier }) });
      if (!response.ok) reject();
      const { id_token:token } = await response.json();
      if (typeof token !== 'string' || token.length > 16000) reject();
      return verifyGoogleIdToken(token,await keysFor(token),{ clientId,nonce,now });
    },
  };
}
