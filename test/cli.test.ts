// The real `npm run trackstack` against stand-ins for the accounts: no request leaves the machine.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { test } from 'node:test';
import { emptyContainers } from './fixtures/fake-gtm.ts';
import { issuer } from './issuer.ts';
import { publish, type Targets } from '../operations.ts';

const root = resolve(import.meta.dirname, '..');
const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'pem', type: 'pkcs8' });
const GTM_KEY = JSON.stringify({ client_email: 'robot@example.iam.test', token_uri: 'https://oauth2.test/token', private_key: privateKey });
const META = 'EAAfake-meta-token-0123456789';
const KEYS = { GTM_SA_KEY: GTM_KEY, CLOUDFLARE_API_TOKEN: 'cf-token', TRACKSTACK_SECRET_META_CAPI_TOKEN___EXAMPLE: META };
const INSTANCE = `{
  "schemaVersion": 1,
  "hosting": { "type": "cloudflare", "worker": "example-consent", "account_id": "${'0'.repeat(32)}" },
  "moduleVersion": "0.5.0",
  "sgtmOrigins": ["https://t.example.org"],
  "umamiSrc": "https://stats.example.org/script.js",
  "consentLog": {}
}
`;
const HOSTS = ['app.example.org', 'example.org', 'shop.example.org', 'www.example.org'];
const seller = issuer();
/** The example has two consent groups, so most tests publish with a license. */
const LICENSE = { TRACKSTACK_LICENSE: seller.token(), STUB_LICENSE_KEY: JSON.stringify(seller.key) };
/** Keys of a client who bought nothing. */
const FREE = { ...KEYS, TRACKSTACK_LICENSE: '' };
const oneGroup = (b: any) => { b.groups.pop(); b.tracking.pop(); };

/** A client who has the keys and a filled directory, and nothing in the accounts yet. */
function client({ instance = INSTANCE, state = {}, brand = (_: any) => {}, bw = 'exit 1' } = {}) {
  const work = mkdtempSync(join(tmpdir(), 'cli-'));
  const dir = join(work, 'client');
  cpSync(join(root, 'test/fixtures/client'), dir, { recursive: true, filter: (path) => !path.endsWith('/dist') });
  writeFileSync(join(dir, 'instance.json'), instance);
  const file = join(dir, 'brands', 'example.json'), data = JSON.parse(readFileSync(file, 'utf8'));
  brand(data);
  writeFileSync(file, JSON.stringify(data));
  const stateFile = join(work, 'state.json');
  // A database with a longer name must not be taken for ours.
  writeFileSync(stateFile, JSON.stringify({ writes: [], databases: [{ name: 'example-consent-consent-log-old', uuid: 'old' }], routes: [], containers: emptyContainers(), ...state }, (_, v) => (v instanceof Map ? { $map: [...v] } : v)));
  // No Bitwarden on this computer.
  mkdirSync(join(work, 'bin'));
  writeFileSync(join(work, 'bin', 'bw'), `#!/bin/sh\n${bw}\n`);
  chmodSync(join(work, 'bin', 'bw'), 0o755);
  const state_ = () => JSON.parse(readFileSync(stateFile, 'utf8'));
  return {
    dir, work, state: state_,
    set: (change: object) => writeFileSync(stateFile, JSON.stringify({ ...state_(), ...change })),
    data: () => JSON.parse(readFileSync(file, 'utf8')),
    text: () => readFileSync(file, 'utf8'),
    write: (text: string) => writeFileSync(file, text),
    instance: () => readFileSync(join(dir, 'instance.json'), 'utf8'),
    edit(change: (data: any) => void) {
      change(data);
      writeFileSync(file, JSON.stringify(data));
    },
    run(args: string[], keys: Record<string, string> = KEYS) {
      const { GTM_SA_KEY, GTM_SA_BW_ENTRY, CLOUDFLARE_API_TOKEN, TRACKSTACK_LICENSE, ...env } = process.env;
      const done = spawnSync('npm', ['run', '--silent', '--prefix', root, 'trackstack', '--', ...args, '--instance', 'client'], {
        cwd: work, encoding: 'utf8', timeout: 60000,
        env: { ...env, ...LICENSE, ...keys, XDG_CONFIG_HOME: join(work, 'config'), HOME: work, INIT_CWD: undefined, PATH: `${join(work, 'bin')}${delimiter}${env.PATH}`, STUB_STATE: stateFile, STUB_INSTANCE: dir,
          NODE_OPTIONS: `--import=${import.meta.resolve('tsx')} --import=${join(root, 'test/fixtures/cli-accounts.ts')}` },
      });
      const out = done.stdout + done.stderr;
      for (const secret of [META, 'cf-token', 'PRIVATE KEY']) assert.ok(!out.includes(secret), `a secret in the output:\n${out}`);
      return { code: done.status, out, stdout: done.stdout };
    },
  };
}
const files = (dir: string) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => readFileSync(join(f.parentPath, f.name), 'utf8')).join('');
const liveTags = (state: any, id: string) => (state.containers[id].live.tag ?? []).length;
const FILES_INSTANCE = INSTANCE.replace(/"hosting": \{.*\},/, '"hosting": { "type": "files" },').replace(/,\n {2}"consentLog": \{\}/, '');
const noGateway = (b: any) => { for (const site of b.groups[0].sites) delete site.gtmPath; };
const succeeds = (result: { code: number | null; out: string }) => assert.equal(result.code, 0, result.out);

test('from nothing to a banner and measurement with one command, and a second run changes nothing', () => {
  const c = client();
  const first = c.run(['publish']);
  succeeds(first);
  const state = c.state();
  assert.deepEqual(state.databases.map((db: any) => [db.name, db.jurisdiction]).at(-1), ['example-consent-consent-log', 'eu']);
  assert.equal(c.instance(), INSTANCE.replace(`"${'0'.repeat(32)}"`, `"${'0'.repeat(32)}", "databaseId": "11111111-2222-4333-8444-000000000002"`));
  assert.deepEqual(state.routes.map((r: any) => [r.pattern, r.script, r.request_limit_fail_open]).sort(), HOSTS.map((h) => [`${h}/_c/*`, 'example-consent', true]));
  for (const id of ['GTM-AAA111', 'GTM-BBB222', 'GTM-CCC333']) assert.ok(liveTags(state, id) > 0, id);
  for (const host of HOSTS) assert.match(first.out, new RegExp(`${host.replaceAll('.', '\\.')}.*ok`));
  assert.match(first.out, /<script src="\/_c\/consent\.js"><\/script>/);
  assert.match(first.out, /commit/i);
  assert.ok(!files(c.dir).includes(META) && !files(c.dir).includes('PRIVATE KEY'));

  const instance = c.instance();
  c.set({ writes: [] });
  succeeds(c.run(['publish']));
  assert.deepEqual(c.state().writes.filter((w: string) => !w.includes('workers/scripts')), []);
  assert.equal(c.instance(), instance);
  succeeds(c.run(['status']));
});

test('everything that is missing is named at once, and nothing is written', () => {
  const c = client();
  const { code, out } = c.run(['publish'], {});
  assert.equal(code, 1);
  for (const what of [/CLOUDFLARE_API_TOKEN/, /GTM_SA_KEY/, /TRACKSTACK_SECRET_META_CAPI_TOKEN___EXAMPLE/]) assert.match(out, what);
  assert.deepEqual([c.state().writes, c.instance()], [[], INSTANCE]);
});

test('a container the service account cannot see is named with the address to add', () => {
  const c = client({ state: { invisible: ['GTM-AAA111', 'GTM-BBB222'] } });
  const { code, out } = c.run(['publish']);
  assert.equal(code, 1);
  for (const id of ['GTM-AAA111', 'GTM-BBB222']) assert.match(out, new RegExp(`${id} is not visible: in Tag Manager add robot@example\\.iam\\.test as a user with Publish`));
  assert.deepEqual(c.state().writes, []);
});

test('a route of another Worker stops the publication and is not overwritten', () => {
  const foreign = { id: '0', pattern: 'shop.example.org/_c/*', script: 'their-worker' };
  const c = client({ state: { routes: [foreign] } });
  const { code, out } = c.run(['publish']);
  assert.equal(code, 1);
  assert.match(out, /shop\.example\.org\/_c\/\*.*their-worker/);
  assert.deepEqual([c.state().writes, c.state().routes], [[], [foreign]]);
});

test('working routes need no access to the zone', () => {
  const c = client();
  succeeds(c.run(['publish']));
  c.set({ zonesHidden: true });
  succeeds(c.run(['publish']));
});

test('a run broken off after the database was made continues with the same one', () => {
  const c = client({ state: { dieAfterDatabase: true } });
  assert.notEqual(c.run(['publish']).code, 0);
  assert.equal(c.instance(), INSTANCE);
  succeeds(c.run(['publish']));
  assert.equal(c.state().databases.length, 2);
  assert.match(c.instance(), /000000000002/);
});

test('a failed step is finished with --resume', () => {
  const c = client({ state: { gtmBroken: true } });
  const failed = c.run(['publish']);
  assert.equal(failed.code, 1);
  assert.match(failed.out, /--resume/);
  c.set({ gtmBroken: false });
  succeeds(c.run(['publish', '--resume']));
  assert.deepEqual(readdirSync(join(c.dir, 'publications')), ['0001.json']);
});

test('check warns about the missing database that publish will make', () => {
  const c = client();
  const checked = c.run(['check'], {});
  succeeds(checked);
  assert.match(checked.out, /warning:.*database.*publish/);
  assert.equal(c.instance(), INSTANCE);
});

test('plan and status work before publish has made the database', () => {
  const c = client();
  const planned = c.run(['plan']);
  assert.equal(planned.code, 2, planned.out);
  assert.match(planned.out, /GTM-AAA111/);
  const before = c.run(['status']);
  assert.match(before.out, /Nothing is published from this directory yet\./);
  assert.deepEqual([c.state().writes, c.instance()], [[], INSTANCE]);
});

test('plan and status work before publish has made the database: tags to remove still come from the history', () => {
  const c = client({ instance: INSTANCE.replace(/,\n {2}"consentLog": \{\}/, ''), brand: (b) => { b.tracking[0].conversions = [{ event: 'generate_lead', meta: 'Lead', name: 'Old Lead' }]; } });
  succeeds(c.run(['publish']));
  writeFileSync(join(c.dir, 'instance.json'), INSTANCE);
  c.edit((b) => { b.tracking[0].conversions = []; });
  c.set({ writes: [] });
  const planned = c.run(['plan']);
  assert.equal(planned.code, 2, planned.out);
  assert.match(planned.out, /- tag "Meta Pixel - Old Lead/);
  assert.match(c.run(['status']).out, /The files changed since the last publication/);
  assert.deepEqual([c.state().writes, c.instance()], [[], INSTANCE]);
});

test('a banner without measurement asks for no Google or Meta key', () => {
  const c = client({ brand: (b) => { delete b.tracking; } });
  succeeds(c.run(['publish'], { CLOUDFLARE_API_TOKEN: 'cf-token' }));
});

test('files hosting publishes the containers, builds the files and says where each goes', () => {
  const c = client({ instance: FILES_INSTANCE, brand: noGateway });
  const first = c.run(['publish'], { ...KEYS, CLOUDFLARE_API_TOKEN: '' });
  assert.equal(first.code, 1, first.out);
  assert.ok(liveTags(c.state(), 'GTM-AAA111') > 0);
  const built = (host: string) => join(c.dir, 'dist', 'hosts', host, '_c', 'consent.js');
  for (const host of HOSTS) {
    assert.ok(existsSync(built(host)));
    assert.match(first.out, new RegExp(`dist/hosts/${host}/_c/consent\\.js.*https://${host}/_c/consent\\.js`));
  }
  c.set({ hosted: Object.fromEntries(HOSTS.map((host) => [host, built(host)])) });
  succeeds(c.run(['publish'], { ...KEYS, CLOUDFLARE_API_TOKEN: '' }));
});

test('plan reads the containers before the first publication; status needs no Cloudflare token', () => {
  const c = client({ instance: INSTANCE.replace(/,\n {2}"consentLog": \{\}/, '') });
  const planned = c.run(['plan']);
  assert.equal(planned.code, 2, planned.out);
  assert.match(planned.out, /GTM-AAA111/);
  assert.deepEqual(c.state().writes, []);
  succeeds(c.run(['publish']));
  succeeds(c.run(['status'], { ...KEYS, CLOUDFLARE_API_TOKEN: '' }));
});

test('a broken draft does not stop --resume, which publishes the saved files', () => {
  const c = client({ state: { gtmBroken: true } });
  c.run(['publish']);
  c.set({ gtmBroken: false });
  writeFileSync(join(c.dir, 'brands', 'broken.json'), '{}');
  writeFileSync(join(c.dir, 'instance.json'), '{');
  const resumed = c.run(['publish', '--resume']);
  assert.match(resumed.out, /example server GTM-BBB222: done/);
});

const REFUSED = /example\.org\/example\/app[\s\S]*https:\/\/github\.com\/jurczykpawel\/trackstack#license/;

test('without a license two groups are refused before anything is made', () => {
  const c = client();
  const { code, out } = c.run(['publish'], FREE);
  assert.equal(code, 1, out);
  assert.match(out, REFUSED);
  assert.deepEqual([c.state().writes, c.instance()], [[], INSTANCE]);
});

test('what the license does not cover and a missing key are named at once', () => {
  const c = client();
  const { code, out } = c.run(['publish'], { ...FREE, CLOUDFLARE_API_TOKEN: '' });
  assert.equal(code, 1, out);
  assert.match(out, REFUSED);
  assert.match(out, /CLOUDFLARE_API_TOKEN/);
  assert.deepEqual(c.state().writes, []);
});

test('one group needs no license', () => {
  succeeds(client({ brand: oneGroup }).run(['publish'], FREE));
});

test('what was published with a license can be corrected after it ends', () => {
  const c = client();
  succeeds(c.run(['publish']));
  c.edit((b) => { b.groups[0].consent.translations.en.consentModal.title = 'Your choice'; });
  succeeds(c.run(['publish', '--same-meaning'], FREE));
});

test('--resume finishes a started publication after the license ends', () => {
  const c = client({ state: { gtmBroken: true } });
  assert.equal(c.run(['publish']).code, 1);
  c.set({ gtmBroken: false });
  succeeds(c.run(['publish', '--resume'], FREE));
});

test('--resume with files hosting builds no file for a group added without a license', () => {
  const c = client({ instance: FILES_INSTANCE, state: { gtmBroken: true }, brand: (b) => { oneGroup(b); noGateway(b); } });
  const keys = { ...FREE, CLOUDFLARE_API_TOKEN: '' };
  assert.equal(c.run(['publish'], keys).code, 1);
  c.edit((b) => { b.groups.push({ id: 'app', consent: { tools: ['ga4'], cookie: { name: 'example_app_consent' }, policyHref: 'https://app.example.org/privacy' }, sites: [{ hosts: ['app.example.org'], gtmId: 'GTM-AAA111' }] }); });
  c.set({ gtmBroken: false });
  const { code, out } = c.run(['publish', '--resume'], keys);
  assert.equal(code, 1, out);
  assert.match(out, /example web GTM-AAA111: done/);
  assert.match(out, REFUSED);
  assert.ok(!existsSync(join(c.dir, 'dist', 'hosts', 'app.example.org')));
});

test('the first check of publish reserves nothing', () => {
  const c = client();
  assert.equal(c.run(['publish'], { ...KEYS, CLOUDFLARE_API_TOKEN: '' }).code, 1);
  assert.ok(!existsSync(join(c.work, 'config', 'trackstack', 'published.json')));
});

test('a resume is not asked about the license', () => {
  const c = client({ state: { gtmBroken: true } });
  assert.equal(c.run(['publish']).code, 1);
  // Without the record and the consent lock nothing proves what was admitted, so asking would refuse.
  rmSync(join(c.work, 'config'), { recursive: true });
  rmSync(join(c.dir, 'consent-lock.json'), { force: true });
  c.set({ gtmBroken: false });
  succeeds(c.run(['publish', '--resume'], FREE));
});

test('a resume waits for what it published, not for the draft', () => {
  const c = client({ state: { gtmBroken: true } });
  assert.equal(c.run(['publish']).code, 1);
  c.set({ gtmBroken: false });
  c.edit((b) => { b.groups[0].consent.translations.en.consentModal.title = 'Changed since'; });
  const { code, out } = c.run(['publish', '--resume']);
  assert.equal(code, 1, out);
  assert.match(out, /The files changed since the last publication: run publish\./);
  for (const host of HOSTS) assert.ok(out.includes(`${host}: ok`), out);
});

test('a measurement server that does not answer is named', () => {
  const c = client({ brand: (b) => { b.tracking[1].sgtm_url = 'https://metrics.example.org/'; } });
  const servers = [...new Set(c.data().tracking.map((t: any) => t.sgtm_url ?? `https://t.${t.domain}`))] as string[];
  assert.equal(servers.length, 2);
  c.set({ health: { [new URL(servers[0]!).origin]: null, [new URL(servers[1]!).origin]: 'Not Found' } });
  const published = c.run(['publish']);
  assert.equal(published.code, 3, published.out);
  assert.ok(liveTags(c.state(), 'GTM-AAA111') > 0);
  for (const server of servers) {
    assert.equal(published.out.split(`${server}: NO ANSWER`).length, 2, published.out);
    assert.match(published.out, new RegExp(`- the measurement server ${server} does not answer.*Google Analytics events are lost`));
  }
  assert.doesNotMatch(published.out, /marked DIFFERENT/);
  assert.equal(c.run(['status']).code, 1);
  c.set({ health: {} });
  const status = c.run(['status']);
  succeeds(status);
  for (const server of servers) assert.ok(status.out.includes(`${server}: ok`), status.out);
});

test('a Google tag TrackStack did not make is named', () => {
  const c = client();
  const tag = (name: string, type: string, key: string, value: string, n: number) => ({ name, type, parameter: [{ type: 'template', key, value }], path: `c/GTM-AAA111/workspaces/0/tags/${n}`, tagId: String(n) });
  const theirs = { tag: [tag('Google Analytics G-EXAMPLE009', 'dest_ga', 'destinationId', 'G-EXAMPLE009', 1), tag('Old gtag', 'googtag', 'tagId', 'G-EXAMPLE008', 2),
    tag('Ads', 'googtag', 'tagId', 'AW-123', 3), tag('Some HTML', 'html', 'html', 'G-EXAMPLE007', 4)] };
  c.set({ containers: { ...c.state().containers, 'GTM-AAA111': { live: theirs, latest: theirs, workspaces: { $map: [] }, versions: [] } } });
  const first = c.run(['publish']);
  succeeds(first);
  const list = first.out.slice(first.out.indexOf('Left to do by hand'));
  for (const name of ['Google Analytics G-EXAMPLE009', 'Old gtag']) assert.match(list, new RegExp(`GTM-AAA111.*"${name}".*past your server.*delete it.*retire\\.tag`));
  assert.doesNotMatch(list, /"Ads"|"Some HTML"|Google Tag - GA4/);
  assert.ok(c.state().containers['GTM-AAA111'].live.tag.some((t: any) => t.name === 'Old gtag'));
  c.edit((b) => { b.tracking.find((t: any) => t.web === 'GTM-AAA111').retire = { tag: ['Google Analytics G-EXAMPLE009', 'Old gtag'] }; });
  assert.doesNotMatch(c.run(['publish']).out, /past your server/);
});

test('a second tag that forwards to Google Analytics from the server container is named', () => {
  const c = client();
  const tag = (name: string, type: string, n: number, more = {}) => ({ name, type, parameter: [], path: `c/GTM-BBB222/workspaces/0/tags/${n}`, tagId: String(n), ...more });
  const theirs = { tag: [tag('GA4', 'sgtmgaaw', 1), tag('Paused GA4', 'sgtmgaaw', 2, { paused: true }), tag('Other', 'sgtmadsct', 3)] };
  c.set({ containers: { ...c.state().containers, 'GTM-BBB222': { live: theirs, latest: theirs, workspaces: { $map: [] }, versions: [] } } });
  const published = c.run(['publish']);
  succeeds(published);
  const list = published.out.slice(published.out.indexOf('Left to do by hand'));
  assert.equal(list.split('GTM-BBB222: ').length, 2, list);
  assert.match(list, /GTM-BBB222: the tag "GA4" also forwards to Google Analytics.*may be counted twice: pause or delete it/);
  assert.doesNotMatch(list, /Forward Events"|"Paused GA4"|"Other"/);
});

test('a locked Bitwarden is one line in the list', () => {
  const c = client({ bw: 'echo "$@" >> "$HOME/bw-args"; echo "? Master password: [hidden]" >&2; echo "    at Object.run (node:internal)" >&2; exit 1' });
  const { code, out } = c.run(['publish'], { CLOUDFLARE_API_TOKEN: 'cf-token', GTM_SA_BW_ENTRY: 'google' });
  assert.equal(code, 1, out);
  assert.doesNotMatch(out, /Master password|node:internal/);
  assert.match(out, /- Google: set GTM_SA_KEY/);
  assert.match(out, /- Meta: set TRACKSTACK_SECRET_/);
  for (const call of readFileSync(join(c.work, 'bw-args'), 'utf8').trim().split('\n')) assert.match(call, /--nointeraction/);
});

/** A brand file that asks for every id Google gives. */
const allNew = (b: any) => {
  for (const site of b.groups.flatMap((group: any) => group.sites)) site.gtmId = 'new';
  for (const entry of b.tracking) Object.assign(entry, { web: 'new', ga4_measurement_id: 'new' }, entry.server && { server: 'new' });
};
const EDIT_ANALYTICS = 'https://www.googleapis.com/auth/analytics.edit';
const NAMES = ['TrackStack app.example.org web', 'TrackStack example.org server', 'TrackStack example.org web'];
const made = (state: any) => (state.made ?? []).map((one: any) => one.name).sort();
const properties = (state: any) => (state.properties ?? []).map((one: any) => one.displayName).sort();

test('one publish makes the containers and the Analytics property and names them in the brand file', () => {
  const c = client({ brand: allNew });
  // Odd spacing: nothing but the asked-for values may change.
  const original = JSON.stringify(c.data(), null, 3).replace(/": /g, '"  :  ');
  c.write(original);
  const first = c.run(['publish'], { ...KEYS, TZ: 'Europe/Warsaw' });
  succeeds(first);
  const state = c.state(), [shop, app] = c.data().tracking;
  assert.deepEqual(made(state), NAMES);
  assert.deepEqual(state.made.map((one: any) => [one.name, one.usageContext]).sort(), NAMES.map((name) => [name, [name.split(' ').at(-1)]]));
  assert.deepEqual(properties(state), ['TrackStack app.example.org', 'TrackStack example.org']);
  assert.deepEqual(state.properties.map((one: any) => [one.timeZone, one.streams.length]), [['Europe/Warsaw', 1], ['Europe/Warsaw', 1]]);
  assert.match(first.out, /time zone Europe\/Warsaw.*change it in Analytics/);
  assert.ok(state.scopes.includes(EDIT_ANALYTICS));
  for (const id of [shop.web, shop.server, app.web]) assert.ok(liveTags(state, id) > 0, id);
  assert.deepEqual(c.data().groups.flatMap((group: any) => group.sites.map((site: any) => site.gtmId)), [shop.web, shop.web, app.web]);
  // Put "new" back where the ids went: the file is the original one.
  assert.equal(c.text().replace(/"(GTM|G)-MADE\d+"/g, '"new"'), original);
  assert.doesNotMatch(first.out, /config-of-/);

  const written = c.text();
  c.set({ writes: [] });
  succeeds(c.run(['publish']));
  assert.deepEqual(c.state().writes.filter((w: string) => !w.includes('workers/scripts')), []);
  assert.equal(c.text(), written);
});

test('an identifier with a typo makes nothing, and without "new" Analytics is not asked for', () => {
  const typo = client({ brand: (b) => { b.tracking[0].web = 'New'; b.tracking[0].ga4_measurement_id = 'G-new'; } });
  assert.equal(typo.run(['publish']).code, 1);
  assert.deepEqual(typo.state().writes, []);
  const plain = client();
  succeeds(plain.run(['publish']));
  assert.ok(!plain.state().scopes.includes(EDIT_ANALYTICS));
});

test('nothing is made while something else is missing', () => {
  const c = client({ brand: allNew });
  assert.equal(c.run(['publish'], { ...KEYS, CLOUDFLARE_API_TOKEN: '' }).code, 1);
  assert.deepEqual(c.state().writes, []);
});

test('check names a "new" that nothing would fill, before anything is made', () => {
  const orphan = client({ brand: (b) => { allNew(b); delete b.tracking; } });
  assert.match(orphan.run(['check'], {}).out, /gtmId "new": no tracking entry of this file covers/);
  assert.equal(orphan.run(['publish']).code, 1);
  const twins = client({ brand: (b) => { allNew(b); b.tracking[1].domain = b.tracking[0].domain; } });
  assert.match(twins.run(['publish']).out, /two tracking entries ask for a new "TrackStack example\.org web"/);
  assert.deepEqual([orphan.state().writes, twins.state().writes], [[], []]);
});

test('a run cut in the middle uses what it already made', () => {
  for (const after of ['container', 'property']) {
    const c = client({ brand: allNew, state: { dieAfter: after } });
    assert.notEqual(c.run(['publish']).code, 0);
    succeeds(c.run(['publish']));
    assert.deepEqual(made(c.state()), NAMES, after);
    assert.deepEqual(properties(c.state()), ['TrackStack app.example.org', 'TrackStack example.org'], after);
  }
});

test('with more than one Google account the command asks which one', () => {
  const c = client({ brand: allNew, state: { gtmAccounts: ['1', '2'], gaAccounts: ['7', '8'] } });
  const asked = c.run(['publish']);
  assert.equal(asked.code, 1, asked.out);
  assert.match(asked.out, /GTM_ACCOUNT_ID.*Example 1 \(1\), Example 2 \(2\)/);
  assert.match(asked.out, /GA_ACCOUNT_ID.*Stats 7 \(7\), Stats 8 \(8\)/);
  assert.deepEqual(c.state().writes, []);
  succeeds(c.run(['publish'], { ...KEYS, GTM_ACCOUNT_ID: '2', GA_ACCOUNT_ID: '8' }));
  assert.deepEqual(c.state().made.map((one: any) => one.account), ['2', '2', '2']);
  assert.deepEqual(c.state().properties.map((one: any) => one.parent), ['accounts/8', 'accounts/8']);

  const none = client({ brand: allNew, state: { gtmAccounts: [], gaAccounts: [] } });
  const { code, out } = none.run(['publish']);
  assert.equal(code, 1, out);
  assert.match(out, /add robot@example\.iam\.test as an administrator of the Tag Manager account/);
  assert.match(out, /add robot@example\.iam\.test as an Editor of the Analytics account.*Google Analytics Admin API/);
  assert.deepEqual(none.state().writes, []);
});

test('check and plan work before anything is made', () => {
  const c = client({ brand: allNew });
  const original = c.text();
  const checked = c.run(['check'], {});
  succeeds(checked);
  assert.doesNotMatch(checked.out, /GTM-NEW|no entry in tracking/);
  const planned = c.run(['plan']);
  assert.equal(planned.code, 2, planned.out);
  for (const name of NAMES) assert.ok(planned.out.includes(`+ container "${name}"`), planned.out);
  for (const name of ['TrackStack app.example.org', 'TrackStack example.org']) assert.ok(planned.out.includes(`+ Analytics property "${name}"`), planned.out);
  // Each entry shows its own tags.
  const [app, shop] = ['example-app web new', 'example web new'].map((head) => planned.out.split('== ').find((part) => part.startsWith(head))!);
  assert.match(shop!, /\+ tag "Meta Pixel - Purchase/);
  assert.doesNotMatch(app!, /Purchase/);
  assert.match(app!, /\+ tag "Google Tag - GA4/);
  assert.match(c.run(['status']).out, /Nothing is published from this directory yet\./);
  assert.deepEqual([c.state().writes, c.text()], [[], original]);
});

test('server-config prints the configuration of the server container', () => {
  const c = client();
  const one = c.run(['server-config'], { GTM_SA_KEY: GTM_KEY });
  succeeds(one);
  assert.equal(one.stdout, 'config-of-GTM-BBB222\n');
  c.edit((b) => { b.tracking[1].server = 'GTM-CCC333'; b.tracking[1].capi_token_entry = 'Meta CAPI Token - Example'; });
  assert.equal(c.run(['server-config'], { GTM_SA_KEY: GTM_KEY }).stdout, 'GTM-BBB222 config-of-GTM-BBB222\nGTM-CCC333 config-of-GTM-CCC333\n');
  assert.deepEqual(c.state().writes, []);
  const unmade = client({ brand: allNew }).run(['server-config'], { GTM_SA_KEY: GTM_KEY });
  assert.equal(unmade.code, 1);
  assert.match(unmade.out, /publish/);
  // A silent measurement server: publish names the command, never the value.
  const silent = client({ state: { health: { 'https://t.example.org': null } } });
  const published = silent.run(['publish']);
  assert.match(published.out, /trackstack -- server-config --instance/);
  assert.doesNotMatch(published.out, /config-of-/);
});

test('server-config --json names each server container with its addresses and configuration', () => {
  const c = client();
  const json = () => {
    const run = c.run(['server-config', '--json'], { GTM_SA_KEY: GTM_KEY });
    succeeds(run);
    return JSON.parse(run.stdout);
  };
  const [first] = c.data().tracking;
  assert.deepEqual(json(), [{ id: 'GTM-BBB222', urls: [first.sgtm_url ?? `https://t.${first.domain}`], config: 'config-of-GTM-BBB222' }]);
  // Two entries on one container and address, a third with its own.
  c.edit((b) => {
    b.tracking = [{ ...first, sgtm_url: 'https://t.example.org' }, { ...first, sgtm_url: 'https://t.example.org/' }, { ...first, sgtm_url: 'https://metrics.example.org' },
      { ...first, server: 'GTM-CCC333', domain: 'example.net', sgtm_url: undefined }];
  });
  assert.deepEqual(json(), [
    { id: 'GTM-BBB222', urls: ['https://t.example.org', 'https://metrics.example.org'], config: 'config-of-GTM-BBB222' },
    { id: 'GTM-CCC333', urls: ['https://t.example.net'], config: 'config-of-GTM-CCC333' },
  ]);
  assert.deepEqual(c.state().writes, []);
});

const SILENT = { health: { 'https://t.example.org': null } };

test('publish exits with 3 when only the measurement server is silent', () => {
  const c = client({ state: SILENT });
  const published = c.run(['publish']);
  assert.equal(published.code, 3, published.out);
  assert.match(published.out, /https:\/\/t\.example\.org: NO ANSWER/);
  assert.doesNotMatch(published.out, /DIFFERENT/);
  // `status` keeps its meaning.
  assert.equal(c.run(['status']).code, 1);
  c.set({ health: {} });
  succeeds(c.run(['publish']));
});

test('a host that has handed out the new file is not reported by a slower place of the network', () => {
  const c = client({ state: { turnsOlder: 'example.org' } });
  const published = c.run(['publish']);
  assert.deepEqual(c.state().olderAfterNew, ['example.org']);
  succeeds(published);
  assert.doesNotMatch(published.out, /DIFFERENT/);
  assert.match(c.run(['status']).out, /^example\.org: DIFFERENT/m);
});

test('publish exits with 1 when a host differs, whatever the measurement server does', () => {
  // Plain files: nobody has uploaded them yet, so every host differs.
  const c = client({ instance: JSON.stringify({ ...JSON.parse(INSTANCE), hosting: { type: 'files' }, consentLog: undefined }), state: SILENT,
    brand: (b) => { for (const site of b.groups.flatMap((group: any) => group.sites)) delete site.gtmPath; } });
  const published = c.run(['publish']);
  assert.match(published.out, /: DIFFERENT/);
  assert.match(published.out, /NO ANSWER/);
  assert.equal(published.code, 1, published.out);
});

const newPixel = (b: any) => { b.tracking[0].meta_pixel_id = 'new'; };
const PIXEL = 'TrackStack example.org';
const STEP = /Business settings → System users → trackstack-robot → Assign assets/;
const pixelWrites = (state: any) => state.writes.filter((w: string) => w.includes('adspixels'));
const pixelsNamed = (state: any) => state.meta.pixels.filter((one: any) => one.name === PIXEL);
const keyStayedInHeaders = (state: any) => assert.ok(!state.writes.includes('a key in an address'));

test('plan shows the pixels the Meta key already sees before one is made', () => {
  const c = client({ brand: newPixel });
  const original = c.text();
  succeeds(c.run(['check'], {}));
  const planned = c.run(['plan']);
  assert.equal(planned.code, 2, planned.out);
  assert.match(planned.out, /\+ Meta pixel "TrackStack example\.org" in the ad account Ads 500 \(act_500\)/);
  assert.match(planned.out, /Example shop \(100000000000001\), Old pixel \(100000000000002\).*instead of "new"/);
  assert.deepEqual([c.state().writes, c.text()], [[], original]);
  keyStayedInHeaders(c.state());

  const blind = client({ brand: newPixel, state: { meta: { ads: false } } }).run(['plan']);
  assert.match(blind.out, /ads_management/);
});

test('one publish makes the pixel once and names it in the brand file', () => {
  // No server container: "new" alone needs the key.
  const c = client({ brand: (b) => { newPixel(b); delete b.tracking[0].server; } });
  const original = c.text();
  const first = c.run(['publish']);
  succeeds(first);
  const id = c.data().tracking[0].meta_pixel_id;
  assert.deepEqual(pixelsNamed(c.state()).map((one: any) => one.id), [id]);
  assert.equal(c.text().replace(`"${id}"`, '"new"'), original);
  assert.deepEqual(pixelWrites(c.state()), ['POST act_500/adspixels']);
  assert.doesNotMatch(first.out, /Assign assets/);
  keyStayedInHeaders(c.state());
  c.set({ writes: [] });
  succeeds(c.run(['publish']));
  assert.deepEqual(pixelWrites(c.state()), []);
});

test('a lost answer from Meta never makes a second pixel', () => {
  for (const lost of ['500', 'cut', 'empty']) {
    const c = client({ brand: newPixel, state: { meta: { lost } } });
    const first = c.run(['publish']);
    assert.equal(first.code, 1, first.out);
    assert.match(first.out, /run publish again/);
    assert.equal(c.data().tracking[0].meta_pixel_id, 'new');
    assert.deepEqual(pixelWrites(c.state()), ['POST act_500/adspixels'], lost);
    succeeds(c.run(['publish']));
    assert.deepEqual(pixelWrites(c.state()), ['POST act_500/adspixels'], lost);
    assert.deepEqual(pixelsNamed(c.state()).map((one: any) => one.id), [c.data().tracking[0].meta_pixel_id]);
  }
});

test('an incomplete list of pixels stops before one is made', () => {
  const c = client({ brand: newPixel, state: { meta: { pixels: [{ name: PIXEL, account: '500' }] } } });
  const { code, out } = c.run(['publish']);
  assert.match(out, /incomplete answer/);
  assert.deepEqual([code, c.state().writes], [1, []], out);
});

test('a Meta key without access names the step to take', () => {
  const refusedBeforeWriting = (meta: object, ...expected: RegExp[]) => {
    const c = client({ brand: newPixel, state: { meta } });
    const { code, out } = c.run(['publish']);
    assert.equal(code, 1, out);
    for (const what of expected) assert.match(out, what);
    assert.deepEqual(c.state().writes, []);
  };
  refusedBeforeWriting({ accounts: [] }, STEP, /ad account/);
  refusedBeforeWriting({ accounts: ['500', '600'] }, /META_AD_ACCOUNT_ID.*Ads 500 \(act_500\), Ads 600 \(act_600\)/);
  refusedBeforeWriting({ expired: true }, /code 190/);
  const picked = client({ brand: newPixel, state: { meta: { accounts: ['500', '600'] } } });
  succeeds(picked.run(['publish'], { ...KEYS, META_AD_ACCOUNT_ID: '600' }));
  assert.deepEqual(pixelWrites(picked.state()), ['POST act_600/adspixels']);

  for (const createError of [6200, 6202]) {
    const c = client({ brand: newPixel, state: { meta: { createError } } });
    const { code, out } = c.run(['publish']);
    assert.equal(code, 1, out);
    assert.match(out, /instead of "new".*Old pixel \(100000000000002\)/);
  }
  const forbidden = client({ brand: newPixel, state: { meta: { createError: 200 } } }).run(['publish']);
  assert.match(forbidden.out, STEP);
  // Made, but the key cannot read it: the number stays in the file and the step is named.
  const blind = client({ brand: newPixel, state: { meta: { unassigned: ['2000000000000002'] } } });
  const { out } = blind.run(['publish']);
  assert.equal(blind.data().tracking[0].meta_pixel_id, '2000000000000002');
  assert.match(out, /2000000000000002.*Manage pixel/);
  assert.match(out, STEP);
});

test('"new" for a pixel needs the name of the key, with or without a server container', () => {
  const c = client({ brand: (b) => { newPixel(b); delete b.tracking[0].server; delete b.tracking[0].capi_token_entry; } });
  assert.match(c.run(['check'], {}).out, /meta_pixel_id "new" needs capi_token_entry/);
  assert.equal(c.run(['publish']).code, 1);
  assert.deepEqual(c.state().writes, []);
});

test('a pixel the key cannot use is told after publish and stops nothing', () => {
  for (const [meta, expected] of [[{ unassigned: ['100000000000001'] }, STEP], [{ expired: true }, /code 190/]] as const) {
    const c = client({ state: { meta } });
    const done = c.run(['publish']);
    succeeds(done);
    const left = done.out.split('Left to do by hand:')[1]!;
    assert.match(left, /100000000000001/);
    assert.match(left, expected);
    assert.ok(liveTags(c.state(), 'GTM-BBB222') > 0);
  }
  const fine = client().run(['publish']);
  assert.doesNotMatch(fine.out, /Meta key|Assign assets/);
});

test('a key from Events Manager publishes and is not called broken', () => {
  const c = client({ state: { meta: { ads: false } } });
  const done = c.run(['publish']);
  succeeds(done);
  assert.match(done.out, /cannot be checked from outside.*Events Manager → pixel 100000000000001/);
  assert.doesNotMatch(done.out, /Assign assets|has no access|expired/);
  const asked = client({ brand: newPixel, state: { meta: { ads: false } } });
  const { code, out } = asked.run(['publish']);
  assert.equal(code, 1, out);
  assert.match(out, /system user.*ads_management/);
  assert.deepEqual(asked.state().writes, []);
});

const SERVER_INSTANCE = INSTANCE.replace(/"hosting": \{.*\},/, '"hosting": { "type": "server" },');
const serverFiles = (dir: string) => (existsSync(join(dir, 'dist', 'server')) ? readdirSync(join(dir, 'dist', 'server')).sort() : []);

test('publish writes the server and exits with 3 until the hosts answer with it', async () => {
  const c = client({ instance: SERVER_INSTANCE, brand: noGateway });
  const keys = { ...KEYS, CLOUDFLARE_API_TOKEN: '' };
  const first = c.run(['publish'], keys);
  assert.equal(first.code, 3, first.out);
  assert.deepEqual(serverFiles(c.dir), ['compose.yaml', 'server.mjs']);
  for (const name of ['consent-lock.json', 'consent-texts.json']) assert.ok(existsSync(join(c.dir, name)), name);
  assert.match(first.out, /shop\.example\.org: DIFFERENT/);
  assert.match(first.out, /dist\/server.*\n.*docker compose up -d --force-recreate\n.*\/_c\/\*.*\n.*status/);
  assert.ok(liveTags(c.state(), 'GTM-AAA111') > 0);
  assert.equal(c.run(['status'], keys).code, 1);

  const server = spawn(process.execPath, [join(c.dir, 'dist', 'server', 'server.mjs')], { env: { ...process.env, PORT: '0', CONSENT_DB: join(c.work, 'consent.db') } });
  try {
    const port = await new Promise<number>((done, failed) => {
      server.stdout.on('data', (chunk) => done(Number(String(chunk).match(/:(\d+)/)![1])));
      server.on('exit', (code) => failed(new Error(`the server ended with ${code}`)));
    });
    c.set({ behind: port });
    succeeds(c.run(['status'], keys));
    succeeds(c.run(['publish'], keys));
    c.set({ health: { 'https://t.example.org': null } });
    assert.equal(c.run(['publish'], keys).code, 3);
  } finally {
    server.kill();
  }
});

test('the server is written only by a publication the license covers', async () => {
  const c = client({ instance: SERVER_INSTANCE, brand: noGateway });
  const edge = (command: string, license = '') => spawnSync('npm', ['run', '--silent', '--prefix', join(root, 'cookiestack-edge'), command, '--', '--instance', c.dir], {
    encoding: 'utf8', env: { ...process.env, CLOUDFLARE_API_TOKEN: '', TRACKSTACK_LICENSE: license, XDG_CONFIG_HOME: join(c.work, 'config'), INIT_CWD: undefined },
  });
  const refused = c.run(['publish'], FREE);
  assert.match(refused.out, /license/i);
  assert.equal(refused.code, 1);
  const deployed = edge('deploy');
  assert.equal(deployed.status, 1, deployed.stdout);
  assert.match(deployed.stderr, /license/i);
  succeeds({ code: edge('build').status, out: '' });
  assert.ok(existsSync(join(c.dir, 'dist', 'hosts', 'shop.example.org', '_c', 'consent.js')));
  // A rehearsal is free, so it writes no server.
  const rehearsal = await publish(c.dir, { gtm: async () => ({}), secret: () => '', deployBanner: async () => {}, fetch } as Targets, { author: 'test' });
  assert.equal(rehearsal.steps[0]!.state, 'done', rehearsal.steps[0]!.error);
  assert.deepEqual(serverFiles(c.dir), []);

  c.edit(oneGroup);
  const free = edge('deploy');
  assert.equal(free.status, 0, free.stderr);
  assert.match(free.stdout, /docker compose up -d --force-recreate/);
  assert.deepEqual(serverFiles(c.dir), ['compose.yaml', 'server.mjs']);
});
