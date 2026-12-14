import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.mjs', ['app.mjs', 'text/javascript; charset=utf-8']],
  ['/payroll.mjs', ['payroll.mjs', 'text/javascript; charset=utf-8']],
  ['/storage.mjs', ['storage.mjs', 'text/javascript; charset=utf-8']],
  ['/demo.mjs', ['demo.mjs', 'text/javascript; charset=utf-8']],
  ['/employee.html', ['employee.html', 'text/html; charset=utf-8']],
  ['/employee.mjs', ['employee.mjs', 'text/javascript; charset=utf-8']],
  ['/portal-data.mjs', ['portal-data.mjs', 'text/javascript; charset=utf-8']],
  ['/portal-config.mjs', ['portal-config.mjs', 'text/javascript; charset=utf-8']],
  ['/portal.css', ['portal.css', 'text/css; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/pixelcraft.css', ['pixelcraft.css', 'text/css; charset=utf-8']],
  ['/pixelcraft-inter.woff2', ['pixelcraft-inter.woff2', 'font/woff2']],
  ['/pixelcraft-italianno.woff2', ['pixelcraft-italianno.woff2', 'font/woff2']],
  ['/platform', ['shared.html', 'text/html; charset=utf-8']],
  ['/shared', ['shared.html', 'text/html; charset=utf-8']],
  ['/shared/payroll', ['index.html', 'text/html; charset=utf-8']],
  ['/shared-ui.mjs', ['shared-ui.mjs', 'text/javascript; charset=utf-8']],
  ['/shared.css', ['shared.css', 'text/css; charset=utf-8']],
  ['/signup', ['signup.html', 'text/html; charset=utf-8']],
  ['/signup/company', ['signup.html', 'text/html; charset=utf-8']],
  ['/signup.mjs', ['signup.mjs', 'text/javascript; charset=utf-8']],
  ['/sample', ['index.html', 'text/html; charset=utf-8']],
]);

export function createAppServer(shared = null, publicOrigin = null, { pilot = false } = {}) {
  if (pilot && (!shared || !publicOrigin?.startsWith('https://'))) throw Error('Pilot needs an HTTPS origin and payroll service.');
  const pilotHost = pilot ? new URL(publicOrigin).host : null;
  const server = http.createServer(async (req, res) => {
  const route = String(req.url || '/').split('?')[0];
  const sharedPage = ['/platform','/shared','/shared/payroll','/signup','/signup/company'].includes(route);
  const connect = route === '/employee.html' && !pilot ? 'https://vzzhkhwndgwzmxsgbqds.supabase.co' : sharedPage ? "'self'" : "'none'";
  res.setHeader('Content-Security-Policy', `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src ${connect}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy','no-referrer');
  if (pilot) {
    res.setHeader('X-Robots-Tag','noindex, nofollow');
    if (req.headers.host !== pilotHost || req.headers['x-forwarded-proto'] !== 'https' ||
      !['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) return res.writeHead(403).end();
    res.setHeader('Strict-Transport-Security','max-age=86400');
    if (['GET','HEAD'].includes(req.method)) {
      if (route === '/') return res.writeHead(302,{ Location:'/shared' }).end();
      if (route === '/sample') return res.writeHead(302,{ Location:'https://pixelcraftlk.com/payroll/demo/' }).end();
    }
    if (route === '/platform' || route === '/employee.html') return res.writeHead(404).end();
  }
  if (route.startsWith('/api/') || route.startsWith('/auth/google/')) {
    if (shared) return shared.handle(req,res,publicOrigin || 'http://127.0.0.1:' + server.address().port);
    res.writeHead(503,{ 'Content-Type':'application/json; charset=utf-8' })
      .end(JSON.stringify({ error:'The shared test service is not configured on this port.' }));
    return;
  }
  const asset = assets.get(route);
  if (!['GET', 'HEAD'].includes(req.method) || !asset) {
    res.writeHead(404).end();
    return;
  }
  try {
    const body = await readFile(new URL(asset[0], import.meta.url));
    res.writeHead(200, { 'Content-Type': asset[1] }).end(req.method === 'HEAD' ? undefined : body);
  } catch {
    res.writeHead(500).end();
  }
  });
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  if (process.env.NODE_ENV === 'production') throw Error('Run pilot.mjs for the restricted HTTPS pilot.');
  const port = Number(process.env.SUNETH_PREVIEW_PORT || 4185);
  const database = process.env.SUNETH_SHARED_TEST_DB;
  const google = (await import('./trial.mjs')).googleFromEnvironment();
  const shared = database ? (await import('./shared.mjs')).openShared(resolve(database),{ google }) : null;
  const server = createAppServer(shared,google?.origin);
  server.listen(port,'127.0.0.1', () => console.log(`Suneth Payroll · http://127.0.0.1:${port}`));
  if (shared && process.env.SUNETH_SHARED_BACKUP_DIR) {
    const runBackup = () => shared.verifiedBackup(process.env.SUNETH_SHARED_BACKUP_DIR)
      .then(() => console.log('Verified shared backup completed.'))
      .catch(() => console.error('Shared backup failed verification.'));
    void runBackup();
    setInterval(runBackup,24 * 60 * 60 * 1000).unref();
  }
}
