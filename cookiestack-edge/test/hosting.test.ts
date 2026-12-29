// Where the banner lives: `hosting` in instance.json, and the notation from before it.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { build, deploy, hostingOf, instanceFile, loadInstance, moduleFile } from '../scripts/instance';

const kit = new URL('../', import.meta.url).pathname;
const example = new URL('../../test/fixtures/client/', import.meta.url).pathname;
const DATABASE = '11111111-2222-4333-8444-555555555555';
const ACCOUNT = 'a'.repeat(32);
const cloudflare = { type: 'cloudflare', worker: 'mine-consent', account_id: ACCOUNT };
const OLD = { worker: 'mine-consent', account_id: ACCOUNT };

/** The example client with these fields about its place; `gtmPath: false` takes the gateway paths out. */
function instance(place: object, { gtmPath = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hosting-'));
  cpSync(example, dir, { recursive: true, filter: (path) => !path.endsWith('/dist') });
  const file = join(dir, 'instance.json');
  const { hosting, worker, account_id, consentLog, ...rest } = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...rest, ...place }));
  if (!gtmPath) {
    const brand = join(dir, 'brands', 'example.json');
    writeFileSync(brand, readFileSync(brand, 'utf8').replace(/"gtmPath": "[^"]*",?/g, ''));
  }
  return dir;
}
const files = () => instance({ hosting: { type: 'files' } }, { gtmPath: false });
const load = (dir: string) => loadInstance(dir, { compare: false, moduleOf: () => `${moduleFile('0.4.3')}/* logPath */` });

/** Everything `build` writes, by path. */
function built(dir: string) {
  const out = mkdtempSync(join(tmpdir(), 'hosting-out-'));
  const config = build(load(dir), out);
  const written = readdirSync(out, { recursive: true, withFileTypes: true }).filter((one) => one.isFile())
    .map((one) => join(one.parentPath, one.name)).sort()
    .map((path) => [path.slice(out.length + 1), readFileSync(path, 'utf8').replace(/from '[^']*\/([\w.]+)'/g, "from '$1'")]);
  return { config, written: Object.fromEntries(written) };
}

describe('the two notations', () => {
  it.each([
    ['without a log', { hosting: cloudflare }, OLD],
    ['with a log', { hosting: { ...cloudflare, databaseId: DATABASE }, consentLog: { days: 400 } }, { ...OLD, consentLog: { databaseId: DATABASE, days: 400 } }],
    ['with the log off and the database kept', { hosting: { ...cloudflare, databaseId: DATABASE } }, OLD],
  ])('give the same Worker config and files %s', (_, now, before) => {
    expect(built(instance(now))).toEqual(built(instance(before)));
    expect(hostingOf(load(instance(before)).instance)).toMatchObject(cloudflare);
  });

  it('keeps the content of the file in the loaded instance', () => {
    expect(load(instance(OLD)).instance).not.toHaveProperty('hosting');
  });

  it.each([
    ['both', { hosting: cloudflare, ...OLD }, ['worker', 'account_id']],
    ['both, the database only', { hosting: cloudflare, consentLog: { databaseId: DATABASE } }, ['hosting.databaseId', 'consentLog.databaseId']],
    ['neither', {}, ['hosting']],
    ['half of the old one', { worker: 'mine-consent' }, ['account_id']],
    ['a log without a database', { hosting: cloudflare, consentLog: {} }, ['hosting.databaseId']],
    ['a log without a database, old notation', { ...OLD, consentLog: {} }, ['consentLog.databaseId']],
    ['an unknown place', { hosting: { type: 'ftp' } }, ['hosting.type']],
    ['files with fields', { hosting: { type: 'files', worker: 'x' } }, ['worker']],
    ['a server with fields', { hosting: { type: 'server', worker: 'x' } }, ['worker']],
  ])('rejects %s and names the field', (_, place, fields) => {
    for (const field of fields) expect(() => load(instance(place, { gtmPath: false }))).toThrow(field);
  });
});

describe('a server of your own', () => {
  it('takes a consent log without a database, and no gateway path', () => {
    expect(load(instance({ hosting: { type: 'server' }, consentLog: {} }, { gtmPath: false })).entries.some((entry) => entry.log)).toBe(true);
    expect(() => load(instance({ hosting: { type: 'server' } }))).toThrow(/gtmPath: needs a Worker; remove it \(hosting\.type is "server"\)/);
  });
});

describe('files on any server', () => {
  it('builds only the file of each host', () => {
    const { config, written } = built(files());
    expect(config).toBeUndefined();
    expect(Object.keys(written)).toEqual(load(files()).entries.map(({ host }) => `hosts/${host}/_c/consent.js`).sort());
    expect(written['hosts/shop.example.org/_c/consent.js']).toBe(built(instance(OLD, { gtmPath: false })).written['hosts/shop.example.org/_c/consent.js']);
  });

  it('rejects what needs a Worker', () => {
    expect(() => load(instance({ hosting: { type: 'files' } }))).toThrow(/gtmPath: needs a Worker/);
    expect(() => load(instance({ hosting: { type: 'files' }, consentLog: {} }, { gtmPath: false }))).toThrow(/consentLog: needs a Worker/);
  });

  it('is not deployed, before anything is written', async () => {
    const dir = files();
    let published = false;
    await expect(deploy(load(dir), async () => { published = true; })).rejects.toThrow(/dist\/hosts/);
    expect(published).toBe(false);
    expect(readdirSync(dir).sort()).toEqual(['brands', 'instance.json']);
  });

  it('checks and builds from the command line; deploy and status say what to do instead', () => {
    const dir = files();
    // Two consent groups: published before, so `build` needs no license.
    writeFileSync(join(dir, 'consent-lock.json'), JSON.stringify([...new Set(load(dir).entries.map((entry) => entry.host))].map((host) => ({ cookie: host, revision: 1, hosts: [host] }))));
    const run = (command: string) => spawnSync('npx', ['tsx', 'scripts/cli.ts', command, '--instance', dir], { cwd: kit, encoding: 'utf8', env: { ...process.env, CLOUDFLARE_API_TOKEN: '', XDG_CONFIG_HOME: join(dir, 'config') } });
    expect(run('check').stdout).toContain('ok: 4 hosts');
    expect(run('build').stdout).toContain('built 4 hosts');
    for (const command of ['deploy', 'status']) {
      const { status, stderr } = run(command);
      expect([command, status, stderr.trim().split('\n').length]).toEqual([command, 1, 1]);
      expect(stderr).toMatch(/hosting\.type "files".*dist\/hosts/);
    }
  });
});

it('gives the panel a JSON schema of instance.json', () => {
  const schema = z.toJSONSchema(instanceFile, { io: 'input', unrepresentable: 'any' });
  expect(Object.keys(schema.properties!)).toEqual(expect.arrayContaining(['hosting', 'worker', 'account_id', 'consentLog']));
});
