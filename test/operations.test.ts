import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { FORGET_PATH, withSettings } from '../cookiestack-edge/src/compose.ts';
import { deploy, loadInstance, moduleFile } from '../cookiestack-edge/scripts/instance.ts';
import { consentRevision, cookieConsentOptions, resolveSite, type SiteConsentConfig } from '../packages/site-consent/src/config.js';
import { gtmApi } from '../gtm/api.js';
import { issuer, ownHome } from './issuer.ts';
import { admit, contentOf, filesOf, LicenseRequired } from '../licensing/limit.ts';
import { emptyContainers, fakeGtm } from './fixtures/fake-gtm.js';
import { bannerTexts, check, history, liveFile, plan, preview, publish, status, type Targets } from '../operations.js';

ownHome();
const seller = issuer();
/** The example has two consent groups, so publishing it live takes a license. */
const license = { token: seller.token(), fetch: seller.fetch };
const SECRET = 'EAAfake-secret-token-0123456789';
const author = 'ann';
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

const brandPath = (dir: string) => join(dir, 'brands', 'example.json');
const edit = (dir: string, change: (brand: any) => void) => {
  const brand = JSON.parse(readFileSync(brandPath(dir), 'utf8'));
  change(brand);
  writeFileSync(brandPath(dir), JSON.stringify(brand));
};
const PURCHASE = { event: 'purchase', meta: 'Purchase', params: { value: '{{DLV - ecommerce.value}}', currency: 'EUR' } };
const addPurchase = (dir: string) => edit(dir, (b) => { b.tracking[0].conversions = [PURCHASE]; });
const removePurchase = (dir: string) => edit(dir, (b) => { b.tracking[0].conversions = []; });
/** A copy of the example instance, without its purchase conversion. */
function instance() {
  const dir = mkdtempSync(join(tmpdir(), 'operations-'));
  cpSync('test/fixtures/client', dir, { recursive: true });
  removePurchase(dir);
  return dir;
}

/** The accounts of an instance, with one chosen request that fails. */
function world(dir: string) {
  const containers = emptyContainers();
  const log: string[] = [];
  let count = 0;
  let broken: { at: number; lost: boolean } | undefined;
  let served: any[] = [];
  /** Runs one request; the chosen one fails, either refused or done with the answer lost. */
  async function request<T>(what: string, body: unknown, run: () => T): Promise<T> {
    log.push(what);
    const hit = broken && ++count === broken.at;
    const error = () => Object.assign(new Error(`${what} -> 500 ${JSON.stringify(body ?? {}).slice(0, 300)}`), { status: 500 });
    if (hit && !broken!.lost) throw error();
    const result = run();
    if (hit) throw error();
    return result;
  }
  const gtm = fakeGtm(containers, request);
  const targets: Targets = {
    gtm,
    secret: () => SECRET,
    deployBanner: () => request('deploy banner', undefined, () => {
      served = JSON.parse(readFileSync(join(dir, 'dist', 'worker.ts'), 'utf8').match(/createHandler\(\{ entries: (.*), files: FILES \}\)/)![1]!);
    }),
    fetch: (async (url: string) => {
      const entry = served.find((e) => e.host === new URL(url).host);
      if (!entry) return new Response('', { status: 404 });
      return new Response(withSettings(moduleFile(entry.version), entry.settings, entry.hosts, entry.ownCookieBefore, FORGET_PATH), { headers: { 'x-cookiestack': entry.version } });
    }) as typeof fetch,
  };
  /** Names of everything live, sorted: a duplicate or a leftover shows up. */
  const live = () => Object.fromEntries(Object.entries(containers).map(([id, c]) => [id, Object.fromEntries(Object.entries(c.live).map(([kind, list]) => [kind, (list as any[]).map((e) => e.name ?? e.type).sort()]))]));
  /** Fails the nth request from now. */
  const breakAt = (at: number, lost = false) => { broken = { at, lost }; count = 0; };
  return { targets, containers, log, live, breakAt, heal: () => { broken = undefined; } };
}

const states = (p: { steps: { state: string }[] }) => p.steps.map((s) => s.state);
const allDone = (p: { steps: { state: string }[] }) => assert.ok(p.steps.every((s) => s.state === 'done'), JSON.stringify(p.steps));
const saved = (dir: string) => readdirSync(join(dir, 'publications')).map((f) => readFileSync(join(dir, 'publications', f), 'utf8')).join('');
const noToken = (...results: unknown[]) => assert.ok(!JSON.stringify(results).includes(SECRET) && !JSON.stringify(results).includes(SECRET.slice(0, 12)), 'token in the output');

async function published(dir = instance()) {
  const w = world(dir);
  allDone(await publish(dir, w.targets, { author }));
  return { dir, ...w };
}

test('every failed request of "add a purchase" is finished by one resume, without duplicates', async () => {
  const clean = await published();
  addPurchase(clean.dir);
  const before = clean.log.length;
  allDone(await publish(clean.dir, clean.targets, { author }));
  const requests = clean.log.length - before;
  const expected = clean.live();
  assert.ok(expected['GTM-AAA111']!.tag!.includes('Meta Pixel - Purchase (marketing consent)'));
  assert.ok(requests > 20, `${requests} requests`);

  for (let at = 1; at <= requests; at++) {
    for (const lost of [false, true]) {
      const { dir, targets, live, breakAt, heal } = await published();
      addPurchase(dir);
      breakAt(at, lost);
      const failed = await publish(dir, targets, { author });
      assert.equal(states(failed).filter((s) => s === 'failed').length, 1, `request ${at}`);
      heal();
      const resumed = await publish(dir, targets, { author: 'bob', resume: failed.number });
      allDone(resumed);
      assert.deepEqual(live(), expected, `request ${at}, ${lost ? 'answer lost' : 'refused'}`);
      assert.equal(resumed.number, 2);
      assert.equal(history(dir).length, 2);
      noToken(failed, resumed, saved(dir));
    }
  }
});

test('the workspace of a publication carries its number, also after a resume', async () => {
  const { dir, targets, containers, breakAt, heal } = await published();
  addPurchase(dir);
  breakAt(8);
  await publish(dir, targets, { author });
  heal();
  const names: string[] = [];
  const gtm: Targets['gtm'] = (method, path, body: any) => { if (method === 'POST' && path.endsWith('/workspaces')) names.push(body.name); return targets.gtm(method, path, body); };
  await publish(dir, { ...targets, gtm }, { author, resume: 2 });
  assert.ok([...names, ...Object.values(containers).flatMap((c) => [...c.workspaces.keys()])].every((n) => n === 'trackstack-apply-0002'));
});

test('a removed conversion leaves none of its tags and triggers; a tag made by someone else stays', async () => {
  const dir = instance();
  addPurchase(dir);
  const { targets, containers } = await published(dir);
  const web = containers['GTM-AAA111']!;
  for (const state of [web.live, web.latest]) state.tag.push({ name: 'Foreign tag', type: 'html', path: 'x/tags/1', tagId: '1' });
  const names = () => [...web.live.tag, ...web.live.trigger].map((e: any) => e.name).filter((n: string) => /purchase/i.test(n));
  assert.ok(names().length >= 3);
  removePurchase(dir);
  const changes = await plan(dir, targets);
  assert.ok(changes.find((c) => c.container === 'GTM-AAA111')!.changes.includes('- tag "Meta Pixel - Purchase (marketing consent)"'));
  allDone(await publish(dir, targets, { author }));
  assert.deepEqual(names(), []);
  assert.ok(web.live.tag.some((t: any) => t.name === 'Foreign tag'));
});

test('what a failed publication added is removed by the next one that does not have it', async () => {
  const { dir, targets, containers } = await published();
  addPurchase(dir);
  const gtm: Targets['gtm'] = async (method, path, body) => {
    if (path.startsWith('c/GTM-BBB222')) throw new Error('down');
    return targets.gtm(method, path, body);
  };
  const failed = await publish(dir, { ...targets, gtm }, { author });
  assert.ok(states(failed).includes('failed'));
  const has = () => containers['GTM-AAA111']!.live.tag.some((t: any) => /Purchase/.test(t.name));
  assert.ok(has());
  removePurchase(dir);
  allDone(await publish(dir, targets, { author }));
  assert.ok(!has());
});

test('an instance of files publishes its containers and no banner', async () => {
  const dir = instance(), file = join(dir, 'instance.json');
  const { worker, account_id, hosting, ...rest } = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...rest, hosting: { type: 'files' } }));
  edit(dir, (b) => { for (const site of b.groups[0].sites) delete site.gtmPath; });
  const { targets, log } = world(dir);
  assert.deepEqual(check(dir).problems, []);
  const publication = await publish(dir, targets, { author });
  allDone(publication);
  assert.deepEqual(publication.steps.map((s) => s.kind), ['web', 'web', 'server']);
  assert.ok(!log.includes('deploy banner'));
});

test('the banner goes first, and last when a tool is taken away', async () => {
  const { dir, targets } = await published();
  assert.deepEqual(history(dir)[0]!.steps.map((s) => s.kind), ['banner', 'web', 'web', 'server']);
  edit(dir, (b) => { b.groups[0].consent.tools = ['ga4']; });
  assert.deepEqual((await publish(dir, targets, { author })).steps.map((s) => s.kind), ['web', 'web', 'server', 'banner']);
});

test('a step is on disk as unknown while it runs, and onStep reports each change', async () => {
  const dir = instance();
  const { targets } = world(dir);
  const seen: string[] = [];
  const deployBanner = async () => { seen.push(`file ${history(dir)[0]!.steps[0]!.state}`); };
  allDone(await publish(dir, { ...targets, deployBanner }, { author, onStep: (s) => seen.push(`${s.kind} ${s.state}`) }));
  assert.deepEqual(seen.slice(0, 3), ['banner unknown', 'file unknown', 'banner done']);
  assert.ok(!existsSync(join(dir, 'publications', '.lock')));
});

test('a second publication at the same time is refused; a lock left by a dead process is not', async () => {
  const dir = instance();
  const { targets } = world(dir);
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  const first = publish(dir, { ...targets, deployBanner: () => held }, { author });
  await assert.rejects(publish(dir, targets, { author }), /already running/);
  release();
  allDone(await first);
  writeFileSync(join(dir, 'publications', '.lock'), '999999999');
  allDone(await publish(dir, targets, { author }));
});

test('only the latest publication can be resumed', async () => {
  const { dir, targets } = await published();
  await publish(dir, targets, { author });
  await assert.rejects(publish(dir, targets, { author, resume: 1 }), /latest/);
});

test('status compares the live banner and containers with the last finished publication, and the draft with it', async () => {
  const dir = instance();
  const w = world(dir);
  assert.equal((await status(dir, w.targets)).draft, true);
  allDone(await publish(dir, w.targets, { author }));
  let now = await status(dir, w.targets);
  assert.equal(now.draft, false);
  assert.equal(now.published, 1);
  assert.ok(now.banner.length && now.containers.length && [...now.banner, ...now.containers].every((x) => x.matches));
  w.containers['GTM-CCC333']!.live.tag.pop();
  addPurchase(dir);
  now = await status(dir, w.targets);
  assert.equal(now.draft, true);
  assert.deepEqual(now.containers.filter((c) => !c.matches).map((c) => c.container), ['GTM-CCC333']);
  noToken(now);
});

test('publish from code refuses a brand that still says new', async () => {
  for (const [change, field] of [[(b: any) => { b.tracking[0].web = 'new'; }, /tracking\[0\]\.web/], [(b: any) => { b.groups[0].sites[0].gtmId = 'new'; }, /groups\[0\]\.sites\[0\]\.gtmId/], [(b: any) => { b.tracking[0].meta_pixel_id = 'new'; }, /tracking\[0\]\.meta_pixel_id/]] as const) {
    const dir = instance();
    const file = join(dir, 'brands', 'example.json'), data = JSON.parse(readFileSync(file, 'utf8'));
    change(data);
    writeFileSync(file, JSON.stringify(data));
    const { targets } = world(dir);
    await assert.rejects(publish(dir, targets, { author }), field);
    assert.deepEqual(history(dir), []);
  }
});

test('check returns problems as data, and publish refuses them before writing anything', async () => {
  const dir = instance();
  assert.deepEqual(check(dir).problems, []);
  edit(dir, (b) => { delete b.tracking[0].capi_token_entry; });
  assert.match(check(dir).problems.join(), /capi_token_entry/);
  await assert.rejects(publish(dir, world(dir).targets, { author }), /capi_token_entry/);
  assert.deepEqual(history(dir), []);
  writeFileSync(brandPath(dir), '{');
  assert.equal(check(dir).problems.length, 1);
});

test('plan and preview change nothing on disk and never show the token', async () => {
  const dir = instance();
  const { targets } = world(dir);
  const files = readdirSync(dir, { recursive: true }).sort();
  const changes = await plan(dir, targets);
  assert.ok(changes.some((c) => c.kind === 'server' && c.changes.some((line) => line.includes('CAPI Token'))));
  assert.match(preview(dir, 'example.org'), /Your privacy/);
  assert.throws(() => preview(dir, 'other.example'), /not a host/);
  assert.deepEqual(readdirSync(dir, { recursive: true }).sort(), files);
  const refusing: Targets['gtm'] = async () => { throw new Error(`refused ${SECRET.slice(0, 20)}`); };
  let message = '';
  await plan(dir, { ...targets, gtm: refusing }).catch((e) => { message = e.message; });
  assert.match(message, /refused/);
  noToken(changes);
});

test('a 403 for a request limit is retried like 429, any other 403 is not', async () => {
  const { generateKeyPairSync } = await import('node:crypto');
  const key = JSON.stringify({ client_email: 'a@b', token_uri: 'https://token.invalid', private_key: generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey });
  const run = async (reason: string) => {
    let calls = 0;
    const fake = (async (url: string) => {
      if (url.includes('token.invalid')) return Response.json({ access_token: 't' });
      return ++calls === 1 ? Response.json({ error: { code: 403, errors: [{ domain: 'usageLimits', reason }] } }, { status: 403, headers: { 'retry-after': '0' } }) : Response.json({ ok: true });
    }) as typeof fetch;
    const answer = await gtmApi(key, [], { fetch: fake, gapMs: 0 })('GET', 'accounts').catch((e) => e.status);
    return { calls, answer };
  };
  for (const reason of ['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded']) assert.deepEqual(await run(reason), { calls: 2, answer: { ok: true } });
  assert.deepEqual(await run('insufficientPermissions'), { calls: 1, answer: 403 });
});

test('a changed consent text needs a new revision or sameMeaning; a resume keeps that answer, the plan does not need it', async () => {
  const { dir, targets, breakAt, heal } = await published();
  // The tool taken away puts the containers before the banner, so the failure comes before the new text is on record.
  edit(dir, (b) => { b.groups[0].consent.translations.en.consentModal.description += ' Thanks.'; b.groups[1].consent.tools = ['meta-pixel']; });
  assert.match(check(dir).problems.join(), /raise revision/);
  assert.deepEqual(check(dir, { sameMeaning: true }).problems, []);
  await plan(dir, targets);
  await assert.rejects(publish(dir, targets, { author }), /raise revision/);
  assert.equal(history(dir).length, 1);
  breakAt(1);
  assert.equal((await publish(dir, targets, { author, sameMeaning: true })).sameMeaning, true);
  heal();
  allDone(await publish(dir, targets, { author, resume: 2 }));
  assert.deepEqual(check(dir).problems, []);
});

test('the banner publisher gets the entries, and liveFile is the file a host must serve', async () => {
  const dir = instance();
  const w = world(dir);
  let entries: Parameters<Targets['deployBanner']>[1] = [];
  allDone(await publish(dir, { ...w.targets, deployBanner: async (config, given) => { entries = given; await w.targets.deployBanner(config, given); } }, { author }));
  const entry = entries.find((e) => e.host === 'example.org')!;
  assert.match(liveFile(entry), /Your privacy/);
  assert.equal(liveFile(entry), await (await w.targets.fetch('https://example.org/_c/consent.js')).text());
});

test('bannerTexts gives the ready texts of a group and keeps the consent number', () => {
  const dir = instance();
  const settings = (host: string) => loadInstance(dir, { compare: false }).entries.find((entry) => entry.host === host)!.settings as SiteConsentConfig;
  const number = () => consentRevision(resolveSite(settings('app.example.org')));
  const shown = (lang: string) => cookieConsentOptions(resolveSite(settings('app.example.org')), 'app.example.org', lang).language!.translations[lang];
  const before = { number: number(), pl: shown('pl'), en: shown('en') };
  const app = bannerTexts(dir, 'app.example.org', ['pl', 'en']);
  assert.deepEqual(app.translations, { pl: before.pl, en: before.en });
  edit(dir, (b) => Object.assign(b.groups[1].consent, app));
  assert.equal(number(), before.number);
  assert.deepEqual({ pl: shown('pl'), en: shown('en') }, { pl: before.pl, en: before.en });

  // Own texts already: the number stays; one site of the group with Umami is enough to name it.
  const shop = bannerTexts(dir, 'shop.example.org', ['pl']);
  assert.equal(shop.revision, 1);
  assert.match(JSON.stringify(shop.translations), /Umami.*Meta Pixel/);
  assert.throws(() => bannerTexts(dir, 'other.example.org', ['pl']), /not a host/);
  edit(dir, (b) => { delete b.groups[0].consent.policyHref; });
  assert.throws(() => bannerTexts(dir, 'example.org', ['pl']), /policyHref/);
});

test('a publication to the simulator is no past of the real accounts', async () => {
  const { dir, targets, breakAt } = await published();
  const real = world(dir), live = { ...real.targets, live: true };
  assert.equal((await status(dir, live)).published, undefined);
  assert.ok((await plan(dir, live)).every((one) => one.changes.length));
  breakAt(1);
  const failed = await publish(dir, targets, { author });
  await assert.rejects(async () => publish(dir, live, { author, license, resume: failed.number }), /target changed/);
  allDone(await publish(dir, live, { author, license }));
  assert.equal((await status(dir, live)).published, 3);
  assert.equal((await status(dir, targets)).published, 1);
});

test('only a publication to the real accounts records the banner texts', async () => {
  const dir = instance();
  const { targets } = world(dir);
  const texts = join(dir, 'consent-texts.json');
  allDone(await publish(dir, targets, { author }));
  assert.equal(existsSync(texts), false);
  allDone(await publish(dir, { ...targets, live: true }, { author, license }));
  assert.ok(JSON.parse(readFileSync(texts, 'utf8')).publications.length);
});

test('a live publication over the free limit stops before the first step; a rehearsal is free and proves nothing', async () => {
  ownHome();
  const dir = instance();
  const { targets, log } = world(dir), live = { ...targets, live: true };
  allDone(await publish(dir, targets, { author }));
  const sent = log.length;
  await assert.rejects(async () => publish(dir, live, { author }), LicenseRequired);
  assert.equal(log.length, sent);
  assert.equal(history(dir).length, 1);
  allDone(await publish(dir, live, { author, license }));
  allDone(await publish(dir, live, { author }));
});

/** What `npm run deploy` of the banner does: the check, then the release. */
async function command(dir: string) {
  await admit(dir, contentOf(filesOf(dir)), { ...license, write: true });
  await deploy(loadInstance(dir), async () => {});
}
const rehearse = async (dir: string) => allDone(await publish(dir, world(dir).targets, { author }));
/** A live publication from the panel without a license: a typo fix of what is out. */
const fix = async (dir: string) => allDone(await publish(dir, { ...world(dir).targets, live: true }, { author }));
/** A repository cloned on another computer: publications/ is not committed. */
const cloneElsewhere = (dir: string) => { rmSync(join(dir, 'publications'), { recursive: true, force: true }); ownHome(); };
const lockOf = (dir: string): { rehearsal?: boolean; purposes?: string }[] => JSON.parse(readFileSync(join(dir, 'consent-lock.json'), 'utf8'));

for (const [name, steps] of Object.entries({
  'rehearsal, command, keys': [rehearse, command],
  'command, two rehearsals, keys': [command, rehearse, rehearse],
  'rehearsal before the command, then a clone elsewhere': [rehearse, command, cloneElsewhere],
})) {
  test(`what went out can be fixed without a license: ${name}`, async () => {
    ownHome();
    const dir = instance();
    for (const step of steps) await step(dir);
    // The panel may run where the command's published.json is not: the directory alone has to prove it.
    ownHome();
    await fix(dir);
  });
}

test('rehearsals alone prove nothing, also in a clone without publications', async () => {
  ownHome();
  const dir = instance();
  await rehearse(dir);
  await rehearse(dir);
  await assert.rejects(async () => fix(dir), LicenseRequired);
  cloneElsewhere(dir);
  await assert.rejects(async () => fix(dir), LicenseRequired);
});

test('a rehearsal marks only what it adds to the consent lock; a release replaces the mark', async () => {
  ownHome();
  const dir = instance();
  await rehearse(dir);
  assert.ok(lockOf(dir).length && lockOf(dir).every((entry) => entry.rehearsal === true));
  await command(dir);
  const released = readFileSync(join(dir, 'consent-lock.json'), 'utf8');
  assert.ok(!released.includes('rehearsal'));
  await rehearse(dir);
  assert.equal(readFileSync(join(dir, 'consent-lock.json'), 'utf8'), released);
  // A record from before fingerprints proves as much as the one that takes its place.
  writeFileSync(join(dir, 'consent-lock.json'), JSON.stringify(lockOf(dir).map(({ purposes, ...entry }) => entry)));
  await rehearse(dir);
  assert.ok(lockOf(dir).every((entry) => entry.purposes && !entry.rehearsal));
});
