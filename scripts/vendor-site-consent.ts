import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const SOURCE = new URL('../packages/site-consent/', import.meta.url).pathname;
const [site, flag] = process.argv.slice(2);
if (!site) throw new Error('Usage: npm run vendor -- <site directory> [--script]');
if (flag === '--script') {
  // Plain-script sites: copy the built single file (npm run build first) with version and checksum in its header.
  const built = join(new URL('../dist/site-consent/', import.meta.url).pathname, 'visitor-prefs.js');
  if (!existsSync(built)) throw new Error('Run npm run build first.');
  const code = await readFile(built, 'utf8');
  const { version } = JSON.parse(await readFile(join(SOURCE, 'package.json'), 'utf8'));
  // The copy is the fallback of the cookiestack-edge Worker: it must be the very file the Worker serves for this version.
  const served = new URL(`../cookiestack-edge/versions/${version}.txt`, import.meta.url).pathname;
  if (existsSync(served) && (await readFile(served, 'utf8')) !== code) throw new Error(`dist differs from ${served}: run npm ci && npm run build first.`);
  const stamp = `site-consent ${version} sha256:${createHash('sha256').update(code).digest('hex').slice(0, 16)}`;
  await mkdir(resolve(site), { recursive: true });
  await writeFile(join(resolve(site), 'visitor-prefs.js'), `/* ${stamp}. Generated copy: change packages/site-consent in the trackstack repo and run npm run vendor -- <dir> --script. */\n${code}`);
  console.log(`${stamp} -> ${resolve(site)}/visitor-prefs.js`);
  process.exit(0);
}
const sitePackage = JSON.parse(await readFile(join(site, 'package.json'), 'utf8'));
const deps = { ...sitePackage.dependencies, ...sitePackage.devDependencies };
if (!deps['vanilla-cookieconsent']) throw new Error('The site needs vanilla-cookieconsent in its dependencies.');
if (!deps.astro) throw new Error('Supported sites: Astro (or a plain script: --script).');

const { version } = JSON.parse(await readFile(join(SOURCE, 'package.json'), 'utf8'));
const files = (await readdir(join(SOURCE, 'src'))).filter((f) => (f.endsWith('.ts') && f !== 'script.ts') || f.endsWith('.astro')).sort();
const sources = await Promise.all(files.map((f) => readFile(join(SOURCE, 'src', f), 'utf8')));
const hash = createHash('sha256').update(files.map((f, i) => `${f}\n${sources[i]}`).join('\n')).digest('hex').slice(0, 16);
const stamp = `site-consent ${version} sha256:${hash}`;
const note = `${stamp}. Generated copy: change packages/site-consent in the trackstack repo and run npm run vendor.`;

const target = resolve(site, 'src/vendor/site-consent');
if (existsSync(target)) {
  if (!existsSync(join(target, 'VERSION'))) throw new Error(`${target} exists and was not created by this command.`);
  await rm(target, { recursive: true });
}
await mkdir(target, { recursive: true });
await Promise.all(files.map((file, i) => {
  // .ts specifiers: Node loads csp.ts for the site's astro.config as it is, Vite resolves them too.
  const code = sources[i].replace(/(from '\.\/[\w-]+)\.js'/g, "$1.ts'").replace(/(import\('\.\/[\w-]+)\.js'/g, "$1.ts'");
  const withNote = file.endsWith('.astro') ? code.replace(/^---\n/, `---\n// ${note}\n`) : `// ${note}\n${code}`;
  return writeFile(join(target, file), withNote);
}));
await writeFile(join(target, 'VERSION'), `${stamp}\n`);
console.log(`${stamp} -> ${target} (${files.join(', ')})`);
if (!existsSync(resolve(site, 'src/consent.ts'))) console.log('Next: create src/consent.ts (see packages/site-consent/README.md).');
