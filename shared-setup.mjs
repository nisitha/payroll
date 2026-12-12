import { resolve } from 'node:path';
import { openShared } from './shared.mjs';

const [file, email, role, tenantId, employeeId] = process.argv.slice(2);
if (!file || !email || !role || process.stdin.isTTY) {
  console.error('Use shared-setup.mjs DATABASE EMAIL ROLE [COMPANY_ID] [JOB_ID]. Supply the password via standard input.');
  process.exitCode = 1;
} else {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 1024) throw Error('Password input is too long.');
    chunks.push(chunk);
  }
  const password = Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/,'');
  const service = openShared(resolve(file));
  try {
    service.addAccount({ email,password,role,tenantId:tenantId || null,employeeId:employeeId || null });
    console.log('Shared test account added.');
  } finally { service.close(); }
}
