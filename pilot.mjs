import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAppServer } from './server.mjs';
import { openShared } from './shared.mjs';
import { googleFromEnvironment } from './trial.mjs';

const origin = 'https://payroll.pixelcraftlk.com';
const source = fileURLToPath(new URL('.',import.meta.url));
const inside = (parent, path) => {
  const difference = relative(parent,path);
  return difference === '' || !isAbsolute(difference) && difference !== '..' && !difference.startsWith('..' + sep);
};

async function privateDirectory(path, field) {
  if (!path || !isAbsolute(path)) throw Error(`${field} must name an absolute private directory.`);
  const directory = await realpath(path);
  const info = await lstat(directory);
  if (!info.isDirectory() || inside(source,directory) || inside(directory,source) ||
    process.platform !== 'win32' && (info.uid !== process.getuid() || (info.mode & 0o077))) {
    throw Error(`${field} must be outside the release tree, owned by the service user and private (0700).`);
  }
  return directory;
}

export async function pilotConfiguration(env = process.env) {
  if (env.SUNETH_SHARED_TEST_DB || env.SUNETH_SHARED_BACKUP_DIR) throw Error('Clear local test database and backup settings.');
  if (env.SUNETH_GOOGLE_CALLBACK !== origin + '/auth/google/callback') throw Error('Configure the exact pilot Google callback.');
  const google = googleFromEnvironment(env);
  const emails = (env.PIXELCRAFT_PILOT_EMAILS || '').split(',').map(value => value.trim().toLowerCase());
  if (emails.length > 25 || emails.some(email => email.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    throw Error('Configure 1–25 explicitly invited Google addresses.');
  }
  const data = await privateDirectory(env.PIXELCRAFT_PILOT_DATA_DIR,'PIXELCRAFT_PILOT_DATA_DIR');
  const backupDirectory = await privateDirectory(env.PIXELCRAFT_PILOT_BACKUP_DIR,'PIXELCRAFT_PILOT_BACKUP_DIR');
  if (inside(data,backupDirectory) || inside(backupDirectory,data)) throw Error('Use separate data and backup directories.');
  const database = join(data,'payroll-pilot.sqlite');
  for (const suffix of ['', '-wal', '-shm']) {
    const stat = await lstat(database + suffix).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (stat && (!stat.isFile() || stat.nlink !== 1 || process.platform !== 'win32' &&
      (stat.uid !== process.getuid() || (stat.mode & 0o077)))) throw Error('Pilot SQLite files must be private regular files.');
  }
  const port = Number(env.PORT || 4188);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('PORT must be a valid port number.');
  return { origin, port, database, backupDirectory, google, pilotEmails:new Set(emails) };
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  if (process.argv.length > 3 || process.argv[2] && process.argv[2] !== 'backup') throw Error('Unknown pilot command.');
  process.umask(0o077);
  const config = await pilotConfiguration();
  const shared = openShared(config.database,config);
  if (process.argv[2] === 'backup') {
    try { await shared.verifiedBackup(config.backupDirectory); console.log('Verified payroll pilot backup saved.'); }
    finally { shared.close(); }
  } else {
    const server = createAppServer(shared,config.origin,{ pilot:true });
    server.listen(config.port,'127.0.0.1',() => console.log('PixelCraft Payroll restricted pilot listening.'));
    const stop = () => server.close(() => shared.close());
    process.once('SIGTERM',stop);
    process.once('SIGINT',stop);
  }
}
