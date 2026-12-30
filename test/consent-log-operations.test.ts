// The consent log from the operator's side: what a publication from the panel sends to Cloudflare, and reading and removing one person.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { brandFile, instanceFile, build, loadInstance, moduleFile } from '../cookiestack-edge/scripts/instance.ts';
import { decisionsOf, eraseDecisions, liveFile, liveTargets, type Targets } from '../operations.js';

const KEY = 'cf-secret-key-0123456789';
const DATABASE = '11111111-2222-4333-8444-555555555555';
const ACCOUNT = '0'.repeat(32);
const ME = '00000000-0000-4000-8000-000000000001';
const SOMEONE = '00000000-0000-4000-8000-000000000002';
const SHOP = 'example/site-and-shop';

function instance(consentLog: object | null = { databaseId: DATABASE }) {
  const dir = mkdtempSync(join(tmpdir(), 'log-operations-'));
  cpSync('test/fixtures/client', dir, { recursive: true, filter: (path) => !path.endsWith('/dist') });
  const file = join(dir, 'instance.json');
  // The notation from before `hosting`, which stays valid.
  const { hosting: { type, ...place }, ...rest } = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...rest, ...place, ...(consentLog && { consentLog }) }));
  return dir;
}
const load = (dir: string) => loadInstance(dir, { compare: false, moduleOf: () => `${moduleFile('0.4.3')}/* logPath */` });

type Call = { method: string; url: string; body: any; authorization: string };
/** Runs `work` with Cloudflare answered by `answer`; returns the requests. */
async function cloudflare(work: () => Promise<unknown>, answer: (url: string) => Response = () => Response.json({ success: true, result: [] })) {
  const calls: Call[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    // Every host already has its route, and this key does not see the zone.
    if (!url.startsWith('https://api.cloudflare.com/client/v4/accounts/')) return url.includes('/zones')
      ? Response.json({ success: false }, { status: 403 }) : new Response('', { headers: { 'x-cookiestack': '0.4.3' } });
    const body = init.body instanceof FormData ? JSON.parse(init.body.get('metadata') as string) : JSON.parse(init.body as string);
    calls.push({ method: init.method!, url: url.replace('https://api.cloudflare.com/client/v4/accounts/', ''), body, authorization: new Headers(init.headers).get('authorization')! });
    return answer(url);
  }) as typeof fetch;
  try { await work(); } finally { globalThis.fetch = real; }
  return calls;
}
const targets = () => liveTargets({ gtmKey: '', cloudflareToken: KEY, secret: () => '' });
const upload = (dir: string) => {
  const loaded = load(dir);
  return () => targets().deployBanner(build(loaded)!, loaded.entries);
};
const PLAIN = { main_module: 'worker.js', compatibility_date: '2026-11-20', logpush: false, observability: { enabled: false } };

test('a publication without a log sends the same metadata as before and no schedule', async () => {
  const calls = await cloudflare(upload(instance(null)));
  assert.equal(calls.length, 1);
  assert.equal(JSON.stringify(calls[0]!.body), JSON.stringify(PLAIN));
});

test('a publication with a log binds the database and the limit, and sets no schedule', async () => {
  const [worker, ...more] = await cloudflare(upload(instance()));
  assert.deepEqual(more, []);
  const { bindings, ...rest } = worker!.body;
  assert.deepEqual(rest, PLAIN);
  assert.deepEqual(bindings[0], { type: 'd1', name: 'CONSENT_LOG', id: DATABASE });
  assert.deepEqual({ ...bindings[1], namespace_id: '' }, { type: 'ratelimit', name: 'CONSENT_LIMIT', namespace_id: '', simple: { limit: 10, period: 60 } });
});

test('the panel composes the live file with the log, like the Worker', () => {
  const entry = load(instance()).entries.find(({ host }) => host === 'shop.example.org')!;
  assert.match(liveFile(entry), /"logPath":"\/_c\/log","logVariants":\{"en":"[0-9a-f]{64}"\}/);
});

test('the Cloudflare key reads the database with parameters; a failure names neither the key nor the answer', async () => {
  const database = { account_id: ACCOUNT, databaseId: DATABASE };
  const query = () => targets().log!('SELECT ?', ['one'], database);
  let rows: unknown;
  const [call] = await cloudflare(async () => { rows = await query(); }, () => Response.json({ success: true, result: [{ success: true, results: [{ a: 1 }] }] }));
  assert.deepEqual(rows, [{ a: 1 }]);
  assert.deepEqual([call!.method, call!.url, call!.body, call!.authorization], ['POST', `${ACCOUNT}/d1/database/${DATABASE}/query`, { sql: 'SELECT ?', params: ['one'] }, `Bearer ${KEY}`]);
  const failures: [() => Response, string][] = [
    [() => Response.json({ success: false, errors: [{ message: KEY }] }, { status: 403 }), 'Cloudflare -> 403'],
    [() => new Response(`down ${KEY}`, { status: 500 }), 'Cloudflare -> 500'],
    [() => Response.json({ success: true, result: [] }), 'Cloudflare D1: no result'],
    [() => { throw new Error(KEY); }, 'Cloudflare: connection failed'],
  ];
  for (const [answer, message] of failures) await assert.rejects(cloudflare(query, answer), { message });
});

const { Miniflare, convertV4MiniflareOptions } = createRequire(resolve('cookiestack-edge/package.json'))('miniflare');
let miniflare: any, db: any;
before(async () => {
  miniflare = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default {}', d1Databases: ['CONSENT_LOG'] }));
  db = await miniflare.getD1Database('CONSENT_LOG');
  // The columns the Worker writes; its own tests cover the Worker's statement.
  await db.prepare('CREATE TABLE decisions (event_id TEXT PRIMARY KEY, consent_id TEXT, host TEXT, grp TEXT, variant TEXT, purposes TEXT, action TEXT, received INTEGER)').run();
  const add = (id: string, consent: string, group: string, purposes: string, received: number) =>
    db.prepare('INSERT INTO decisions VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(id, consent, 'shop.example.org', group, 'hash', purposes, 'first', received).run();
  await add('later', ME, SHOP, '', 2000);
  await add('earlier', ME, SHOP, 'analytics,marketing', 1000);
  await add('other-group', ME, 'example/app', '', 1000);
  await add('other-person', SOMEONE, SHOP, '', 1000);
  await add('gone-group', ME, 'example/gone', '', 1000);
});
after(() => miniflare?.dispose());

const operator = (run: Targets['log'] = async (sql, params) => (await db.prepare(sql).bind(...params).all()).results) => ({ log: run }) as Targets;
const ids = async (consentId = ME) => (await decisionsOf(instance(), operator(), consentId)).map((row) => row.event_id);

test('the owner guide uses the settings and operations exercised here', () => {
  const guide = readFileSync('docs/consent-log-policy.md', 'utf8');
  const cookie = brandFile.shape.groups.element.shape.consent.shape.cookie.unwrap().shape;
  const consentLog = instanceFile.shape.consentLog.unwrap().shape;
  const fields = [...guide.matchAll(/`((?:cookie|consentLog)\.\w+)`/g)].map(match => match[1]!);
  assert.deepEqual([...new Set(fields)].sort(), ['consentLog.days', 'cookie.days', 'cookie.name', 'cookie.storageKey']);
  for (const field of fields) {
    const [section, key] = field.split('.');
    assert.ok(Object.hasOwn(section === 'cookie' ? cookie : consentLog, key!), field);
  }
  assert.ok(instanceFile.shape.hosting && guide.includes('`hosting`'));
  for (const operation of [decisionsOf, eraseDecisions]) {
    assert.ok(guide.includes(`${operation.name}(dir, targets, consentId)`), operation.name);
  }
});

test('the D1 commands in the owner guide read and delete one person', async () => {
  const PERSON = '00000000-0000-4000-8000-00000000000a';
  const add = (id: string, consent: string, action: string, received: number) =>
    db.prepare('INSERT INTO decisions VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(id, consent, 'shop.example.org', SHOP, 'hash', '', action, received).run();
  await add('guide-withdraw', PERSON, 'withdraw', 1000);
  await add('guide-first', PERSON, 'first', 2000);
  const guide = readFileSync('docs/consent-log-policy.md', 'utf8');
  const commands = [...guide.matchAll(/^npx wrangler d1 execute <database> --remote --command "([^"]+)"$/gm)].map(match => match[1]!.replace('<consentId>', PERSON));
  assert.equal(commands.length, 2);
  const [read, remove] = commands.map(sql => async () => (await db.prepare(sql).all()).results);
  assert.deepEqual((await read!()).map((row: any) => [row.event_id, row.received_utc]), [['guide-first', '1970-01-01 00:00:02'], ['guide-withdraw', '1970-01-01 00:00:01']]);
  await remove!();
  assert.deepEqual(await read!(), []);
  assert.deepEqual(await ids(SOMEONE), ['other-person']);
});

test('finds the database in `hosting` too, and there is none for files', async () => {
  const written = (hosting: object) => {
    const dir = instance(null), file = join(dir, 'instance.json');
    const { worker, account_id, ...rest } = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...rest, hosting, consentLog: {} }));
    return dir;
  };
  const found: unknown[] = [];
  const reader = operator(async (_, __, database) => { found.push(database); return []; });
  await decisionsOf(written({ type: 'cloudflare', worker: 'example-consent', account_id: ACCOUNT, databaseId: DATABASE }), reader, ME);
  assert.deepEqual(found, [{ account_id: ACCOUNT, databaseId: DATABASE }]);
  await assert.rejects(decisionsOf(written({ type: 'files' }), reader, ME), /hosting\.type "files"/);
  for (const work of [decisionsOf, eraseDecisions]) await assert.rejects(work(written({ type: 'server' }), reader, ME), /node server\.mjs decisions\|erase <consentId>/);
});

test('reads one person across all groups in one query, oldest first', async () => {
  const calls: string[][] = [];
  const reader = operator(async (sql, params, database) => {
    calls.push(params);
    return operator().log!(sql, params, database);
  });
  const [first, gone, other, last, ...more] = await decisionsOf(instance(), reader, ME.toUpperCase());
  assert.deepEqual(calls, [[ME]]);
  assert.deepEqual(more, []);
  assert.deepEqual(first, { event_id: 'earlier', consent_id: ME, host: 'shop.example.org', grp: SHOP, variant: 'hash', purposes: ['analytics', 'marketing'], action: 'first', received: '1970-01-01T00:00:01.000Z' });
  assert.deepEqual([gone!.grp, other!.grp], ['example/gone', 'example/app']);
  assert.deepEqual([last!.event_id, last!.purposes], ['later', []]);
});

test('accepts a whole id and includes former groups with or without the archive', async () => {
  const dir = instance();
  writeFileSync(join(dir, 'consent-texts.json'), JSON.stringify({ texts: {}, publications: [{ time: '2026-01-01T00:00:00.000Z', brand: 'example', group: 'gone', hosts: ['old.example.org'], texts: {} }] }));
  assert.equal((await decisionsOf(dir, operator(), ME)).filter(row => row.grp === 'example/gone').length, 1);
  assert.deepEqual(await ids(), ['earlier', 'gone-group', 'other-group', 'later']);
  for (const bad of ['', ME.slice(0, 8), `${ME}' OR 1=1`]) await assert.rejects(ids(bad), /consentId: the whole id/);
});

test('a missing log, key or database is an error, not an empty history', async () => {
  await assert.rejects(decisionsOf(instance(null), operator(), ME), /consentLog/);
  await assert.rejects(decisionsOf(instance(), {} as Targets, ME), /cannot read the consent log/);
  await assert.rejects(decisionsOf(instance(), operator(async () => { throw new Error('Cloudflare -> 403'); }), ME), /403/);
  assert.deepEqual(await ids(DATABASE), []);
});

test('removes one person with one delete and one check in the same database', async () => {
  const dir = instance(), calls: string[] = [];
  const writer = operator(async (sql, params, database) => {
    calls.push(sql.split(' ')[0]);
    assert.deepEqual(params, [ME]);
    assert.equal(database.databaseId, DATABASE);
    writeFileSync(join(dir, 'instance.json'), '{}');
    return operator().log!(sql, params, database);
  });
  assert.equal(await eraseDecisions(dir, writer, ME), 4);
  assert.deepEqual(calls, ['DELETE', 'SELECT']);
  assert.deepEqual(await ids(), []);
  assert.deepEqual(await ids(SOMEONE), ['other-person']);
  assert.equal(await eraseDecisions(instance(), operator(), ME), 0);
});

test('a removal that leaves rows behind is an error', async () => {
  const deaf = operator(async (sql) => (sql.startsWith('DELETE') ? [] : [{ event_id: 'x', purposes: '', received: 0 }]));
  await assert.rejects(eraseDecisions(instance(), deaf, ME), /1 entries are still there/);
});
