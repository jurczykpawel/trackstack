import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { admit, contentOf, filesOf, LicenseRequired } from '../licensing/limit.ts';
import { issuer } from './issuer.ts';

const temp = () => mkdtempSync(join(tmpdir(), 'limit-'));
type Group = [id: string, ...hosts: string[]];
/** The files of one client. */
const files = (brand: string, groups: Group[], tracked: string[] = [], moduleOnlyHosts?: string[]) => ({
  'instance.json': JSON.stringify({ moduleOnlyHosts }),
  'brands/a.json': JSON.stringify({ id: brand, groups: groups.map(([id, ...hosts]) => ({ id, sites: [{ hosts }] })), tracking: tracked.map((domain) => ({ domain })) }),
});
/** A directory with that draft. */
function draft(of: Record<string, string>, dir = temp()) {
  mkdirSync(join(dir, 'brands'), { recursive: true });
  for (const [name, text] of Object.entries(of)) writeFileSync(join(dir, name), text);
  return dir;
}
const content = (...args: Parameters<typeof files>) => contentOf(files(...args));
const one = (domain: string) => content(domain.split('.')[0]!, [['site', domain]]);
function computer() {
  const dir = temp(), seller = issuer();
  const publish = (from: string, what: ReturnType<typeof contentOf>, options: Partial<Parameters<typeof admit>[2]> = {}) =>
    admit(from, what, { dir, fetch: seller.fetch, token: '', write: true, ...options });
  return { dir, publish, ...seller };
}
const adds = (groups: string[], domains: string[]) => (error: unknown) => {
  assert.ok(error instanceof LicenseRequired);
  assert.deepEqual(error.added, { groups, domains });
  return true;
};

test('the content of a publication: registrable domains of every host, groups by domain, brand and id', () => {
  assert.deepEqual(content('shop', [['main', 'www.example.co.uk', 'a.example.co.uk'], ['app', 'me.github.io']], ['t.example.pl', 'localhost'], ['cdn.example.net']), {
    groups: [{ name: 'example.co.uk/shop/main', hosts: ['www.example.co.uk', 'a.example.co.uk'] }, { name: 'me.github.io/shop/app', hosts: ['me.github.io'] }],
    hosts: ['www.example.co.uk', 'a.example.co.uk', 'me.github.io', 'cdn.example.net', 't.example.pl', 'localhost'],
  });
});

test('one group and one domain over all directories; what is published stays publishable and the only site may move', async () => {
  const { publish, server, dir } = computer(), a = temp(), b = temp();
  await publish(a, one('first.org'));
  assert.equal(statSync(join(dir, 'published.json')).mode & 0o777, 0o600);
  await assert.rejects(publish(b, one('second.org')), adds(['second.org/second/site'], ['second.org']));
  await publish(a, one('first.org'));
  await publish(a, one('moved.org'));
  await assert.rejects(publish(a, content('moved', [['site', 'moved.org'], ['more', 'x.moved.org']])), adds(['moved.org/moved/more'], []));
  assert.equal(server.calls.length, 0);
});

test('two clients with a group of the same name count apart, two copies of one repository count once', async () => {
  const { publish } = computer(), same = content('site', [['main', 'first.org']]);
  await publish(temp(), same);
  await publish(temp(), same);
  await assert.rejects(publish(temp(), content('site', [['main', 'second.org']])), adds(['second.org/site/main'], ['second.org']));
});

test('a partial publication adds to the entry of its directory', async () => {
  const { publish } = computer(), a = draft(files('shop', [], ['first.org', 'second.org']));
  await publish(a, { groups: [], hosts: ['first.org'] });
  await assert.rejects(publish(a, { groups: [], hosts: ['second.org'] }), adds([], ['second.org']));
  await publish(a, { groups: [], hosts: ['www.first.org'] });
});

/** What the command line puts out: `gtm apply --publish` a domain, `deploy` the whole directory. */
const gtm = (publish: ReturnType<typeof computer>['publish'], dir: string, domain: string) => publish(dir, { groups: [], hosts: [domain] });
const banner = (publish: ReturnType<typeof computer>['publish'], dir: string) => publish(dir, contentOf(filesOf(dir)));
const gtmOnly = (...domains: string[]) => {
  const { 'brands/a.json': brand } = files('shop', [], domains);
  return { 'brands/a.json': brand };
};

test('the only site moves to another domain with GTM alone, also after a first publication that failed', async () => {
  const { publish } = computer(), a = draft(gtmOnly('typo.org'));
  // The record is written before Google answers, so a failed first try looks the same.
  await gtm(publish, a, 'typo.org');
  draft(gtmOnly('right.org'), a);
  await gtm(publish, a, 'right.org');
  // The one place is taken again: by no second brand of the directory and by no second client.
  draft(gtmOnly('right.org', 'second.org'), a);
  await assert.rejects(gtm(publish, a, 'second.org'), adds([], ['second.org']));
  await assert.rejects(gtm(publish, draft(gtmOnly('third.org')), 'third.org'), adds([], ['third.org']));
});

test('the only site moves to another domain with a banner, whichever command goes first, also after a failed publication', async () => {
  for (const [first, second] of [[gtm, banner], [banner, gtm]]) {
    const { publish } = computer(), a = draft(files('shop', [['main', 'old.org']], ['old.org']));
    await banner(publish, a);
    await gtm(publish, a, 'old.org');
    draft(files('shop', [['main', 'new.org']], ['new.org']), a);
    await first!(publish, a, 'new.org');
    await second!(publish, a, 'new.org');
    await assert.rejects(banner(publish, draft(files('other', [['main', 'second.org']]))), adds(['second.org/other/main'], ['second.org']));
  }
});

test('a rehearsal entry of the consent lock is no proof, an entry without the mark is', async () => {
  const { publish } = computer(), a = temp();
  await publish(temp(), one('first.org'));
  const lock = (rehearsal?: true) => writeFileSync(join(a, 'consent-lock.json'), JSON.stringify([{ cookie: 'c', revision: 0, hosts: ['second.org'], rehearsal }]));
  lock(true);
  await assert.rejects(publish(a, one('second.org')), LicenseRequired);
  lock();
  await publish(a, one('second.org'));
});

test('a license counts domains, not groups; after it ends what is published goes on', async () => {
  const { publish, token, server } = computer(), [a, b, c] = [temp(), temp(), temp()];
  const two = token({ tier: '2' });
  const site = (domain: string) => content(domain, [['one', domain], ['two', `x.${domain}`]]);
  await publish(a, site('first.org'), { token: two });
  await publish(b, site('second.org'), { token: two });
  await assert.rejects(publish(c, site('third.org'), { token: two }), (error: LicenseRequired) => adds([], ['third.org'])(error) && error.covers === 2 && /covers 2 domains/.test(error.message));
  server.calls.length = 0;
  await publish(a, site('first.org'));
  await publish(b, site('second.org'));
  assert.equal(server.calls.length, 0);
});

test('the refusal says what is missing and where to buy, without the token', async () => {
  const { publish, token, server } = computer(), b = temp();
  await publish(temp(), one('first.org'));
  const message = async (value: string) => (await publish(b, one('second.org'), { token: value }).catch((error: Error) => error.message))!;
  const expired = token({ exp: 1700000000 });
  for (const [value, why] of [['', 'No license is set'], [expired, 'ended on 2023-11-14'], ['garbage', 'was rejected']] as const) {
    const text = await message(value) as string;
    for (const part of [why, 'second.org', 'one consent group and one domain', 'keeps working', 'TRACKSTACK_LICENSE', 'https://github.com/jurczykpawel/trackstack#license']) assert.ok(text.includes(part), `${part} in: ${text}`);
    assert.ok(!value || !text.includes(value));
  }
  server.offline = true;
  assert.match(await message(token({ order: 'new' })) as string, /license server does not answer/);
});

test('a directory that is gone frees its place but still proves its domains', async () => {
  const { publish } = computer(), a = temp();
  await publish(a, one('first.org'));
  rmSync(a, { recursive: true });
  await publish(temp(), one('second.org'));
  // Both count now: the old one as published before, the new one as occupied.
  await publish(temp(), one('first.org'));
  await assert.rejects(publish(temp(), one('third.org')), LicenseRequired);
});

test('the record of the directory and a finished live publication prove what is published', async () => {
  const { publish } = computer(), locked = temp(), published = temp(), unfinished = temp();
  await publish(temp(), one('first.org'));
  writeFileSync(join(locked, 'consent-lock.json'), JSON.stringify([{ cookie: 'c', revision: 0, hosts: ['second.org'] }]));
  await publish(locked, one('second.org'));
  const save = (dir: string, publication: object) => { mkdirSync(join(dir, 'publications')); writeFileSync(join(dir, 'publications/0001.json'), JSON.stringify(publication)); };
  save(published, { live: true, files: files('third', [['site', 'third.org']]), steps: [{ state: 'done' }] });
  await publish(published, one('third.org'));
  save(unfinished, { live: true, files: files('fourth', [['site', 'fourth.org']]), steps: [{ state: 'failed' }] });
  await assert.rejects(publish(unfinished, one('fourth.org')), LicenseRequired);
});

test('a broken record counts as empty, a directory without write access does not stop a free publication', async () => {
  const { publish, dir } = computer();
  writeFileSync(join(dir, 'published.json'), '{"x": 1');
  await publish(temp(), one('first.org'));
  assert.ok(JSON.parse(readFileSync(join(dir, 'published.json'), 'utf8')));
  const closed = temp();
  chmodSync(closed, 0o500);
  await admit(temp(), one('first.org'), { dir: join(closed, 'trackstack'), token: '', write: true });
  assert.ok(!existsSync(join(closed, 'trackstack')));
});

test('looking does not write', async () => {
  const { publish, dir } = computer();
  await publish(temp(), one('first.org'), { write: undefined });
  assert.ok(!existsSync(join(dir, 'published.json')));
});

test('of two processes publishing at once one passes, and a killed one leaves no lock', async () => {
  const dir = temp();
  const run = (domain: string, hang = false) => new Promise<number | null>((done) => {
    const child = spawn(process.execPath, ['--import', 'tsx', '-e', `
      const { admit } = await import('./licensing/limit.ts');
      const { locked } = await import('./licensing/gate.ts');
      if (${hang}) locked(${JSON.stringify(dir)}, () => process.kill(process.pid, 'SIGKILL'));
      await admit(${JSON.stringify(temp())}, { groups: [], hosts: ['${domain}'] }, { dir: ${JSON.stringify(dir)}, token: '', write: true }).catch(() => process.exit(3));
    `], { stdio: 'inherit' });
    child.on('exit', done);
  });
  await run('first.org', true);
  rmSync(join(dir, 'published.json'), { force: true });
  const codes = await Promise.all(['a.org', 'b.org', 'c.org', 'd.org'].map((domain) => run(domain)));
  assert.deepEqual(codes.sort(), [0, 3, 3, 3]);
});

test('a name nobody can register is no domain; its group counts as any other', async () => {
  const { publish } = computer(), a = temp();
  await publish(a, content('shop', [['main', 'first.org']], ['trackstack-test.invalid']));
  await publish(a, content('shop', [['main', 'first.org']], [], ['cdn.example.invalid']));
  await assert.rejects(publish(temp(), content('test', [['main', 'a.invalid']])), adds(['a.invalid/test/main'], []));
});

test('a damaged publication file proves nothing and stops nothing', async () => {
  const { publish } = computer();
  await publish(temp(), one('first.org'));
  for (const damaged of ['{"live": true, "files', 'null', '{"live": true}', JSON.stringify({ live: true, files: { 'brands/a.json': '{' }, steps: [] }), JSON.stringify({ files: files('x', []) , live: true })]) {
    const dir = temp();
    mkdirSync(join(dir, 'publications'));
    writeFileSync(join(dir, 'publications/0001.json'), damaged);
    await assert.rejects(publish(dir, one('second.org')), LicenseRequired, damaged);
    await publish(dir, one('first.org'), { write: undefined });
  }
});

test('the record of another computer proves what it lists, though its directories are not here', async () => {
  const old = computer(), here = computer(), gone = [temp(), temp()];
  const seller = old.token({ tier: '2' });
  await old.publish(gone[0]!, one('first.org'), { token: seller, fetch: old.fetch });
  await old.publish(gone[1]!, one('second.org'), { token: seller, fetch: old.fetch });
  for (const dir of gone) rmSync(dir, { recursive: true });
  writeFileSync(join(here.dir, 'published.json'), readFileSync(join(old.dir, 'published.json')));
  await here.publish(temp(), one('first.org'));
  await here.publish(temp(), one('second.org'));
});

test('an unreadable configuration directory does not stop a publication that fits', async () => {
  const dir = temp();
  chmodSync(dir, 0);
  try { await admit(temp(), one('first.org'), { dir, token: '', write: true }); } finally { chmodSync(dir, 0o700); }
});

/** A draft with one file per brand; a brand left out is taken out of the directory. */
function brands(dir: string, ...list: Record<string, string>[]) {
  rmSync(join(dir, 'brands'), { recursive: true, force: true });
  return draft(Object.fromEntries(list.flatMap((one, index) => Object.entries(one).map(([name, text]) => [name.replace('a.json', `${index}.json`), text]))), dir);
}

test('a brand taken out of the draft and put back stays publishable after the license ends', async () => {
  const { publish, token } = computer(), a = brands(temp(), gtmOnly('first.org'), gtmOnly('second.org'));
  for (const domain of ['first.org', 'second.org']) await publish(a, { groups: [], hosts: [domain] }, { token: token({ tier: '2' }) });
  brands(a, gtmOnly('first.org'));
  await gtm(publish, a, 'first.org');
  brands(a, gtmOnly('first.org'), gtmOnly('second.org'));
  await gtm(publish, a, 'second.org');
});

test('a typo in the domain of one brand, while another is published, does not cost its place', async () => {
  const { publish, token } = computer(), a = brands(temp(), gtmOnly('first.org'), gtmOnly('second.org'));
  for (const domain of ['first.org', 'second.org']) await publish(a, { groups: [], hosts: [domain] }, { token: token({ tier: '2' }) });
  brands(a, gtmOnly('first.org'), gtmOnly('secnod.org'));
  await gtm(publish, a, 'first.org');
  await assert.rejects(gtm(publish, a, 'secnod.org'), adds([], ['secnod.org']));
  brands(a, gtmOnly('first.org'), gtmOnly('second.org'));
  await gtm(publish, a, 'second.org');
});

test('a group of a `files` directory taken out and put back stays publishable after the license ends', async () => {
  const { publish, token } = computer(), both = files('shop', [['main', 'first.org'], ['app', 'app.first.org']], ['first.org']);
  const a = draft(both);
  await publish(a, contentOf(both), { token: token({ tier: '1' }) });
  draft(files('shop', [['main', 'first.org']], ['first.org']), a);
  await gtm(publish, a, 'first.org');
  draft(both, a);
  await banner(publish, a);
});

test('whatever went out of a directory can go out of it again without a license, after every short order of publications', async () => {
  const { dir, publish, token } = computer(), paid = token({ tier: '2' }), record = join(dir, 'published.json');
  const brand = { a: files('a', [['site', 'first.org']], ['first.org']), b: files('b', [['site', 'second.org']], ['second.org']) };
  type Step = { name: string; from: string; list: Record<string, string>[]; what: ReturnType<typeof contentOf> };
  const steps: Step[] = [['one', temp()], ['two', temp()]].flatMap(([place, from]) => [[brand.a], [brand.b], [brand.a, brand.b]].flatMap((list) => {
    const full = contentOf(filesOf(brands(from!, ...list)));
    const domains = [...new Set(full.hosts)];
    return [{ name: `${place}: all of ${domains}`, from: from!, list, what: full },
      ...domains.map((domain) => ({ name: `${place}: gtm ${domain} of ${domains}`, from: from!, list, what: { groups: [], hosts: [domain] } }))];
  }));
  // The names of a record in one order: a decision depends on the draft and on which names the record lists.
  const sorted = (value: unknown): unknown => (Array.isArray(value) ? value.map(sorted).sort()
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([x], [y]) => (x < y ? -1 : 1)).map(([key, inner]) => [key, sorted(inner)])) : value);
  const known = new Map<string, Promise<string | undefined>>();
  const drafts = new Map<string, Step['list']>();
  /** The record after `step`, or undefined when it is refused. */
  const after = (before: string, step: Step, license = ''): Promise<string | undefined> => {
    const key = JSON.stringify([before, step.name, license]);
    if (!known.has(key)) known.set(key, (async () => {
      // The license is read only after a refusal, so what fits without one needs no second run.
      const free: string | undefined = license && await after(before, step);
      if (free) return free;
      writeFileSync(record, before);
      if (drafts.get(step.from) !== step.list) brands(step.from, ...step.list);
      drafts.set(step.from, step.list);
      try { await publish(step.from, step.what, { token: license }); } catch (error) { assert.ok(error instanceof LicenseRequired, `${error}`); return undefined; }
      return JSON.stringify(sorted(JSON.parse(readFileSync(record, 'utf8'))));
    })());
    return known.get(key)!;
  };
  // Orders that end in the same record and the same publications go on as one.
  let orders = [{ text: '{}', out: [] as Step[], path: [] as string[] }];
  const seen = new Set<string>();
  for (let length = 1; length <= 4; length++) {
    const next: typeof orders = [];
    for (const order of orders) for (const step of steps) for (const license of ['', paid]) {
      const text = await after(order.text, step, license);
      if (!text) continue;
      const out = steps.filter((one) => one === step || order.out.includes(one));
      const key = JSON.stringify([text, out.map(({ name }) => name)]);
      if (seen.has(key)) continue;
      seen.add(key);
      const path = [...order.path, `${step.name}${license && ' (license)'}`];
      for (const again of out) assert.ok(await after(text, again), `${path.join(' → ')} → refused: ${again.name}`);
      next.push({ text, out, path });
    }
    orders = next;
  }
  // Without refusals and without a license that lets more through the walk would show nothing.
  const results = await Promise.all(known.values());
  assert.ok(results.includes(undefined) && orders.some(({ path }) => path.some((name) => name.endsWith('(license)'))));
});

test('what never went out is still refused after the license ends: a client, a brand, a group', async () => {
  const { publish, token } = computer(), sites = [files('one', [['site', 'first.org']]), files('two', [['site', 'second.org']])];
  const a = brands(temp(), ...sites);
  await publish(a, contentOf(filesOf(a)), { token: token({ tier: '2' }) });
  await assert.rejects(banner(publish, draft(files('three', [['site', 'third.org']]))), adds(['third.org/three/site'], ['third.org']));
  brands(a, ...sites, files('three', [['site', 'third.org']]));
  await assert.rejects(banner(publish, a), adds(['third.org/three/site'], ['third.org']));
  brands(a, sites[0]!, files('two', [['site', 'second.org'], ['more', 'x.second.org']]));
  await assert.rejects(banner(publish, a), adds(['second.org/two/more'], []));
});

test('a record without `proven` or with a damaged one goes on', async () => {
  for (const proven of [undefined, null, 'x', [], { groups: [] }, { groups: 1, domains: ['third.org'] }]) {
    const { dir, publish } = computer(), a = brands(temp(), gtmOnly('first.org'), gtmOnly('second.org'));
    writeFileSync(join(dir, 'published.json'), JSON.stringify({ [realpathSync(a)]: { groups: [], domains: ['first.org', 'second.org'], proven } }));
    brands(a, gtmOnly('first.org'));
    await gtm(publish, a, 'first.org');
    brands(a, gtmOnly('first.org'), gtmOnly('second.org'));
    await gtm(publish, a, 'second.org');
    await assert.rejects(gtm(publish, a, 'third.org'), adds([], ['third.org']));
  }
});

test('a site that moved takes no place of a license any more', async () => {
  const { publish, token } = computer(), two = { token: token({ tier: '2' }) }, a = temp();
  await publish(a, one('first.org'), two);
  await publish(a, one('second.org'), two);
  await publish(temp(), one('third.org'), two);
});
