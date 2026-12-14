import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';

const destination = resolve(process.argv[2] ?? 'work/github-pages');
const source = file => new URL(`../${file}`, import.meta.url);
await mkdir(destination, { recursive: true });

for (const file of ['style.css', 'portal.css', 'pixelcraft-inter.woff2', 'pixelcraft-italianno.woff2']) {
  await copyFile(source(file), join(destination, file));
}

for (const module of ['app', 'payroll', 'storage', 'demo', 'employee', 'portal-data', 'portal-config']) {
  const code = await readFile(source(`${module}.mjs`), 'utf8');
  await writeFile(join(destination, `${module}.js`), code.replace(/(from '\.\/[\w-]+)\.mjs'/g, "$1.js'"));
}

const portal = await readFile(source('employee.html'), 'utf8');
await writeFile(join(destination, 'employee.html'), portal
  .replace('  <meta charset="utf-8">', `  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self'; connect-src https://vzzhkhwndgwzmxsgbqds.supabase.co; base-uri 'none'; form-action 'none'">`)
  .replace('src="./employee.mjs"', 'src="./employee.js"'));

const styles = await readFile(source('pixelcraft.css'), 'utf8');
await writeFile(join(destination, 'pixelcraft.css'), styles.replaceAll("url('/pixelcraft-", "url('./pixelcraft-"));

const page = await readFile(source('index.html'), 'utf8');
await writeFile(join(destination, 'index.html'), page
  .replace('  <meta charset="utf-8">', `  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src data:; base-uri 'none'; form-action 'none'">`)
  .replaceAll('href="/', 'href="./')
  .replace('<body class="payroll-workspace">','<body class="payroll-workspace" data-gro-market>')
  .replace('src="/app.mjs"', 'src="./app.js"'));
await writeFile(join(destination, '.nojekyll'), '');
