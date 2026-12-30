// The consent file and log on a plain server: the built `dist/server/server.mjs`, as a client runs it.
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { build, deploy, loadInstance, type Instance } from '../scripts/instance';
import { outdated, sync } from '../scripts/sync';
import { limiter } from '../server/server';
import { withSettings } from '../src/compose';
import { createHandler } from '../src/handler';
import { FILES } from '../src/versions';

const example = new URL('../../test/fixtures/client/', import.meta.url).pathname;
const HOST = 'shop.example.org';
const ID = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';

let loaded: Instance, server: string;
beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'server-'));
  cpSync(example, dir, { recursive: true, filter: (path) => !path.endsWith('/dist') });
  const file = join(dir, 'instance.json'), brand = join(dir, 'brands', 'example.json');
  const { hosting: _, ...rest } = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...rest, moduleVersion: '0.5.0', hosting: { type: 'server' }, consentLog: {} }));
  writeFileSync(brand, readFileSync(brand, 'utf8').replace(/"gtmPath": "[^"]*",?/g, ''));
  loaded = loadInstance(dir);
  await deploy(loaded, async () => { throw new Error('a server has nothing to upload'); });
  server = join(dir, 'dist', 'server', 'server.mjs');
});

const running: ChildProcess[] = [];
afterEach(() => { for (const child of running.splice(0)) child.kill('SIGKILL'); });

async function start(database = join(mkdtempSync(join(tmpdir(), 'server-db-')), 'consent.db'), env: Record<string, string> = {}) {
  const child = spawn(process.execPath, [server], { env: { ...process.env, PORT: '0', CONSENT_DB: database, ...env } });
  running.push(child);
  let output = '';
  const port = await new Promise<number>((done, failed) => {
    for (const stream of [child.stdout!, child.stderr!]) stream.on('data', (chunk) => {
      output += chunk;
      const found = output.match(/listening on [\d.]+:(\d+)/);
      if (found) done(Number(found[1]));
    });
    child.on('exit', () => failed(new Error(output)));
  });
  const stop = async () => {
    const code = new Promise((done) => child.on('exit', done));
    child.kill('SIGTERM');
    return code;
  };
  return { port, database, stop, output: () => output };
}

interface Sent { method?: string; headers?: Record<string, string>; body?: string; chunked?: boolean }
/** What the proxy in front sends on: `fetch` would not let a test choose the Host. */
function send(port: number, path: string, { method = 'GET', headers = {}, body, chunked }: Sent = {}) {
  return new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((done, failed) => {
    const length = body !== undefined && !chunked ? { 'content-length': String(Buffer.byteLength(body)) } : {};
    const sent = request({ host: '127.0.0.1', port, path, method, headers: { host: HOST, ...length, ...headers } }, (response) => {
      let text = '';
      response.on('data', (chunk) => { text += chunk; });
      response.on('end', () => done({ status: response.statusCode!, headers: response.headers, body: text }));
    });
    sent.on('error', failed);
    if (chunked) sent.write(body);
    sent.end(chunked ? undefined : body);
  });
}

const decision = (change: object = {}) => JSON.stringify({ eventId: ID, consentId: ID, variant: loaded.entries.find(({ host }) => host === HOST)!.log!.variants.en, purposes: ['analytics'], action: 'first', ...change });
let visitor = 0;
const log = (port: number, body = decision(), { ip = `192.0.2.${++visitor}`, headers = {}, ...rest }: Sent & { ip?: string } = {}) =>
  send(port, '/_c/log', { method: 'POST', body, headers: { origin: `https://${HOST}`, 'x-forwarded-for': ip, ...headers }, ...rest });
/** The counter starts anew at each full minute: near the end of one, wait for the next. */
const fullWindow = async () => {
  const left = 60_000 - (Date.now() % 60_000);
  if (left < 10_000) await new Promise((done) => setTimeout(done, left));
};

describe('against the Worker', () => {
  let miniflare: Miniflare, bindings: { CONSENT_LOG: D1Database; CONSENT_LIMIT: RateLimit };
  beforeAll(async () => {
    miniflare = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default {}', d1Databases: ['CONSENT_LOG'], ratelimits: { CONSENT_LIMIT: { simple: { limit: 10, period: 60 }, namespace_id: '1' } } }));
    bindings = await miniflare.getBindings();
  });
  afterAll(() => miniflare.dispose());

  it('the server answers every route as the Worker does', async () => {
    await fullWindow();
    const { port, output } = await start();
    const handler = createHandler({ entries: loaded.entries, files: FILES });
    const ctx = { passThroughOnException() {}, waitUntil() {} };
    const own = { origin: `https://${HOST}` };
    const etag = String((await send(port, '/_c/consent.js')).headers.etag);
    type Step = [status: number, path: string, sent?: Sent & { ip?: string }];
    const post = (status: number, body: string, sent: Sent & { ip?: string; headers?: Record<string, string> } = {}): Step =>
      [status, '/_c/log', { method: 'POST', body, ...sent, headers: { ...own, ...sent.headers } }];
    const steps: Step[] = [
      [200, '/_c/consent.js'],
      [200, '/_c/consent.js?v=1', { method: 'HEAD' }],
      [304, '/_c/consent.js', { headers: { 'if-none-match': etag } }],
      [405, '/_c/consent.js', { method: 'POST', body: 'x' }],
      [204, '/_c/forget?analytics&marketing', { method: 'POST', headers: own }],
      [403, '/_c/forget?analytics', { method: 'POST', headers: { 'sec-fetch-site': 'cross-site' } }],
      post(204, decision()), post(204, decision()),
      post(409, decision({ purposes: ['marketing'] })),
      post(400, 'x'),
      post(413, 'x'.repeat(1001)),
      post(413, 'x'.repeat(5000), { chunked: true }),
      post(403, decision(), { headers: { origin: 'https://other.example.net' } }),
      [405, '/_c/log'],
      [404, '/_c/other.js'],
      [404, '/_c/consent.js', { headers: { host: 'unknown.example.net' } }],
      post(503, decision({ variant: 'f'.repeat(64) })),
      ...Array.from({ length: 10 }, () => post(204, decision(), { ip: '198.51.100.7' })),
      post(429, decision(), { ip: '198.51.100.7' }),
    ];
    for (const [status, path, { ip = `203.0.113.${++visitor}`, headers = {}, method = 'GET', body, chunked } = {}] of steps) {
      const host = headers.host ?? HOST;
      const answer = await handler.fetch!(new Request(`https://${host}${path}`, { method, body, headers: { ...headers, 'cf-connecting-ip': ip } }) as never, bindings as never, ctx as never) as Response;
      const served = await send(port, path, { method, body, chunked, headers: { ...headers, 'x-forwarded-for': ip } });
      const { date, connection, 'keep-alive': keep, 'content-length': length, 'transfer-encoding': encoding, ...own_ } = served.headers;
      const cookies = answer.headers.getSetCookie();
      const expected = { ...Object.fromEntries(answer.headers), ...(cookies.length && { 'set-cookie': cookies }) };
      expect([path, method, served.status, own_, served.body]).toEqual([path, method, answer.status, expected, await answer.text()]);
      expect([path, method, answer.status]).toEqual([path, method, status]);
    }
    expect((await send(port, '/healthz')).body).toBe('ok');
    expect(output()).not.toMatch(/198\.51\.100|00000000-0000|_c\//);
  });
});

it('the copy for a server host is the file the server serves', async () => {
  const { port } = await start();
  const live = await send(port, '/_c/consent.js');
  expect(live.status).toBe(200);
  const { version, settings, hosts, ownCookieBefore } = loaded.entries.find(({ host }) => host === HOST)!;
  const plain = withSettings(FILES[version]!, settings, hosts, ownCookieBefore);
  const repo = mkdtempSync(join(tmpdir(), 'copies-'));
  cpSync(join(loaded.dir, 'brands'), join(repo, 'brands'), { recursive: true });
  const copy = join(repo, 'public/_c/consent.js');
  for (const hosting of [
    { type: 'cloudflare', worker: 'example-consent', account_id: '0'.repeat(32), databaseId: ID },
    { type: 'files' },
    { type: 'server' },
  ] as const) {
    const config = { ...loaded.instance, hosting, consentLog: hosting.type === 'files' ? undefined : {} };
    writeFileSync(join(repo, 'instance.json'), JSON.stringify(config));
    const client = loadInstance(repo);
    if (hosting.type === 'server') expect.soft(outdated(client, HOST, repo)).toEqual(['public/_c/consent.js']);
    build(client, join(repo, 'dist'));
    sync(client, HOST, repo);
    const expected = hosting.type === 'server' ? live.body : plain;
    expect.soft(readFileSync(copy, 'utf8') === expected, hosting.type + ' sync').toBe(true);
    expect.soft(readFileSync(join(repo, 'dist/hosts', HOST, '_c/consent.js'), 'utf8') === expected, hosting.type + ' build').toBe(true);
    expect(outdated(client, HOST, repo)).toEqual([]);
  }
});

it('an unexpected failure answers 503, a broken address 400', async () => {
  const { port } = await start();
  expect((await log(port, decision(), { headers: { host: 'shop.example.org:bad' } })).status).toBe(400);
  // Fail while converting a valid POST to a Fetch request, before the log can handle errors itself.
  const fail = 'globalThis.Request = class { constructor() { throw new Error() } }';
  const broken = await start(undefined, { NODE_OPTIONS: '--import=data:text/javascript,' + encodeURIComponent(fail) });
  expect((await log(broken.port)).status).toBe(503);
});

it('an erased person is gone from the database file', async () => {
  const { port, database } = await start();
  expect((await log(port, decision({ eventId: OTHER }))).status).toBe(204);
  expect(readFileSync(database).includes(ID)).toBe(true);
  const result = spawnSync(process.execPath, [server, 'erase', ID], { env: { ...process.env, CONSENT_DB: database } });
  expect(result.stdout.toString()).toBe('removed: 1\n');
  expect(readFileSync(database).includes(ID)).toBe(false);
});

it('expired decisions leave no identifier in the database file', async () => {
  const first = await start();
  expect((await log(first.port)).status).toBe(204);
  await first.stop();
  const db = new DatabaseSync(first.database);
  db.exec('UPDATE decisions SET received = 0');
  db.close();
  expect(readFileSync(first.database).includes(ID)).toBe(true);
  const again = await start(first.database);
  expect((await send(again.port, '/_c/consent.js')).status).toBe(200);
  await vi.waitFor(() => expect(readFileSync(first.database).includes(ID)).toBe(false));
});

it('a decision survives a restart of the server', async () => {
  const first = await start();
  expect((await log(first.port)).status).toBe(204);
  expect(await first.stop()).toBe(0);
  const again = await start(first.database);
  expect((await log(again.port)).status).toBe(204);
  expect((await log(again.port, decision({ purposes: ['marketing'] }))).status).toBe(409);
});

it('only the address added by the nearest proxy counts for the limit', async () => {
  await fullWindow();
  const { port } = await start();
  const statuses: number[] = [];
  for (let i = 0; i < 11; i++) statuses.push((await log(port, decision(), { ip: `10.0.0.${i}, 198.51.100.1`, headers: { 'cf-connecting-ip': `10.1.0.${i}` } })).status);
  expect(statuses).toEqual([...Array(10).fill(204), 429]);
  expect((await log(port, decision(), { ip: '198.51.100.1, 198.51.100.2' })).status).toBe(204);

  const behind = await start(undefined, { CLIENT_IP_HEADER: 'CF-Connecting-IP' });
  const named: number[] = [];
  for (let i = 0; i < 11; i++) named.push((await log(behind.port, decision(), { ip: `10.0.0.${i}`, headers: { 'cf-connecting-ip': '198.51.100.3' } })).status);
  expect(named).toEqual([...Array(10).fill(204), 429]);

  // A new minute forgets the earlier keys.
  vi.useFakeTimers({ toFake: ['Date'], now: 0 });
  try {
    const counter = limiter({ limit: 1, period: 60 });
    const tries = async () => (await counter.limit({ key: 'one' })).success;
    expect([await tries(), await tries()]).toEqual([true, false]);
    vi.setSystemTime(60_000);
    expect([await tries(), counter.size]).toEqual([true, 1]);
  } finally {
    vi.useRealTimers();
  }
});

it('one person is read and erased on the server', async () => {
  const { port, database } = await start();
  const command = (...args: string[]) => spawnSync(process.execPath, [server, ...args], { encoding: 'utf8', env: { ...process.env, CONSENT_DB: database } });
  expect(JSON.parse(command('decisions', ID).stdout)).toEqual([]);
  await log(port);
  await log(port, decision({ eventId: OTHER, purposes: [], action: 'withdraw' }));
  await log(port, decision({ eventId: '00000000-0000-4000-8000-000000000003', consentId: OTHER }));
  const guide = readFileSync('../docs/consent-log-policy.md', 'utf8');
  const commands = [...guide.matchAll(/^docker compose exec consent node server\.mjs (\w+) '<consentId>'$/gm)];
  const actions = commands.map(match => match[1]!);
  expect(actions).toEqual(['decisions', 'erase']);
  const found = JSON.parse(command(actions[0]!, ID.toUpperCase()).stdout);
  expect(found.map((one: object) => Object.keys(one))).toEqual(Array(2).fill(['event_id', 'consent_id', 'host', 'grp', 'variant', 'purposes', 'action', 'received']));
  expect(found[0]).toMatchObject({ event_id: ID, consent_id: ID, host: HOST, grp: 'example/site-and-shop', purposes: ['analytics'], action: 'first', received: expect.stringMatching(/^\d{4}-.*Z$/) });
  expect(command(actions[1]!, ID).stdout).toBe('removed: 2\n');
  expect(JSON.parse(command('decisions', ID).stdout)).toEqual([]);
  expect(JSON.parse(command('decisions', OTHER).stdout)).toHaveLength(1);
  for (const args of [['erase', 'me'], ['erase'], ['other', ID]]) expect([args, command(...args).status]).toEqual([args, 1]);
});
