import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { build, deploy, loadInstance, moduleFile, servedFiles, textHashes } from '../scripts/instance';
import { workerFile, type Entry } from '../src/compose';
import { select } from '../src/person';
import { createHandler } from '../src/handler';

const example = new URL('../../test/fixtures/client/', import.meta.url).pathname;
const DATABASE = '11111111-2222-4333-8444-555555555555';
const ID = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const HOST = 'a.example.test';
const hex = (letter: string) => letter.repeat(64);
const [NOW_TEXT, OLD_TEXT, OTHER_GROUP] = [hex('a'), hex('b'), hex('c')];
const logged = (host: string, texts: Record<string, string>): Entry => ({
  host, zone: 'example.test', version: '1.0.0', settings: {}, hosts: [host], log: { days: 30, variants: { en: NOW_TEXT }, accepted: texts },
});
const ENTRIES = [logged(HOST, { [NOW_TEXT]: 'example/site', [OLD_TEXT]: 'example/site' }), logged('b.example.test', { [OTHER_GROUP]: 'example/app' }), { host: 'c.example.test', zone: 'example.test', version: '1.0.0' }];
const entry = { eventId: ID, consentId: ID, variant: NOW_TEXT, purposes: ['analytics'], action: 'first' };
const DAY = 86_400_000;

let miniflare: Miniflare, db: D1Database, limit: RateLimit;
beforeAll(async () => {
  const { simple, namespace_id } = build(load(instance({ databaseId: DATABASE })))!.ratelimits![0]!;
  miniflare = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default {}', d1Databases: ['CONSENT_LOG'], ratelimits: { CONSENT_LIMIT: { simple, namespace_id } } }));
  ({ CONSENT_LOG: db, CONSENT_LIMIT: limit } = await miniflare.getBindings<{ CONSENT_LOG: D1Database; CONSENT_LIMIT: RateLimit }>());
});
afterAll(() => miniflare.dispose());
beforeEach(async () => { await db.prepare('DROP TABLE IF EXISTS decisions').run(); });

const handler = () => createHandler({ entries: ENTRIES, files: { '1.0.0': '' } });
/** Work the Worker left to finish after its answers. */
let later: Promise<unknown>[] = [];
const ctx = { passThroughOnException() {}, waitUntil: (work: Promise<unknown>) => { later.push(work); } };
beforeEach(() => { later = []; });
let visitor = 0;
interface Options { host?: string; origin?: string; method?: string; env?: object; ip?: string; on?: ReturnType<typeof handler> }
async function send(body: unknown, { host = HOST, origin = `https://${host}`, method = 'POST', env, ip = `192.0.2.${++visitor}`, on = handler() }: Options = {}) {
  const request = new Request(`https://${host}/_c/log`, {
    method, headers: { origin, 'cf-connecting-ip': ip }, ...(method === 'POST' && { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
  return (await on.fetch!(request as never, (env ?? { CONSENT_LOG: db, CONSENT_LIMIT: limit }) as never, ctx as never)) as Response;
}
/** Miniflare starts counting anew at each full minute: near the end of one, wait for the next. */
const fullWindow = async () => {
  const left = 60_000 - (Date.now() % 60_000);
  if (left < 10_000) await new Promise((done) => setTimeout(done, left));
};
const status = async (body: unknown, options?: Options) => (await send(body, options)).status;
const rows = async () => (await db.prepare('SELECT * FROM decisions ORDER BY received').all().catch(() => ({ results: [] }))).results;

describe('consent log route', () => {
  it.each(['first', 'again'])('stores one row with what was chosen (%s) and nothing about the visitor', async (action) => {
    const response = await send({ ...entry, action });
    expect(response.status).toBe(204);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const [row, ...more] = await rows();
    expect(more).toEqual([]);
    expect(row).toEqual({ event_id: ID, consent_id: ID, host: HOST, grp: 'example/site', variant: NOW_TEXT, purposes: 'analytics', action, received: expect.any(Number) });
    expect(Math.abs((row!.received as number) - Date.now())).toBeLessThan(30_000);
  });

  it('a first consent received after its withdrawal is still read first', async () => {
    expect(await status({ ...entry, action: 'withdraw', purposes: [] })).toBe(204);
    expect(await status({ ...entry, eventId: OTHER })).toBe(204);
    const decisions = await select(async sql => (await db.prepare(sql).bind(ID).all()).results);
    expect(decisions.map(row => row.action)).toEqual(['first', 'withdraw']);
  });

  it('uses the person index across groups', async () => {
    expect(await status(entry)).toBe(204);
    for (const sql of ["SELECT * FROM decisions WHERE consent_id = ? ORDER BY action <> 'first', received, event_id", 'DELETE FROM decisions WHERE consent_id = ? RETURNING event_id']) {
      const plan = await db.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(ID).all();
      expect(plan.results.map(row => row.detail).join(' ')).toMatch(/SEARCH decisions USING (?:COVERING )?INDEX decisions_person/);
    }
  });

  it('answers 204 to a repeat and 409 to other content under the same id', async () => {
    expect(await status(entry)).toBe(204);
    expect(await status(entry)).toBe(204);
    for (const change of [{ purposes: ['marketing'] }, { consentId: OTHER }, { variant: OLD_TEXT }, { action: 'change' }]) expect(await status({ ...entry, ...change })).toBe(409);
    expect(await rows()).toHaveLength(1);
  });

  it('a first refusal from an older module is answered 204 and not stored', async () => {
    expect(await status({ ...entry, purposes: [] })).toBe(204);
    expect(await status({ ...entry, purposes: [], variant: OTHER_GROUP })).toBe(204);
    expect(await rows()).toEqual([]);
    expect(await status({ ...entry, purposes: [], action: 'again' })).toBe(204);
    expect(await rows()).toHaveLength(1);
  });

  it('keeps one row of two requests at once', async () => {
    const on = handler();
    expect(await Promise.all([status(entry, { on }), status(entry, { on })])).toEqual([204, 204]);
    expect(await rows()).toHaveLength(1);
  });

  it('takes an older text of the host, and no text of another host', async () => {
    expect(await status({ ...entry, variant: OLD_TEXT })).toBe(204);
    expect(await status({ ...entry, eventId: OTHER, variant: OTHER_GROUP })).toBe(503);
    expect(await rows()).toHaveLength(1);
  });

  it.each([
    ['not JSON', 'x'], ['null', 'null'], ['an id that is not one', { ...entry, consentId: 'me' }], ['no event id', { ...entry, eventId: undefined }],
    ['an id in a list', { ...entry, eventId: [ID] }], ['a purpose of its own', { ...entry, purposes: ['other'] }], ['purposes as text', { ...entry, purposes: 'analytics' }],
    ['an unknown action', { ...entry, action: 'other' }], ['a short hash', { ...entry, variant: 'abc' }], ['a hash that is not hex', { ...entry, variant: hex('z') }],
  ])('refuses %s with 400', async (_name, body) => {
    expect(await status(body)).toBe(400);
    expect(await rows()).toEqual([]);
  });

  it('refuses more than 1000 bytes, counted as bytes', async () => {
    expect(await status('x'.repeat(1001))).toBe(413);
    expect(await status('ż'.repeat(501))).toBe(413);
    expect(await status('x'.repeat(1000))).toBe(400);
    const request = new Request(`https://${HOST}/_c/log`, {
      method: 'POST', headers: { origin: `https://${HOST}`, 'content-length': '1001' }, body: 'x'.repeat(1001),
    });
    const answer = await handler().fetch!(request as never, { CONSENT_LOG: db, CONSENT_LIMIT: limit }, ctx as never);
    expect([answer.status, request.bodyUsed]).toEqual([413, false]);
  });

  it('answers only pages of the host, and only POST', async () => {
    expect(await status(entry, { origin: 'https://other.example.test' })).toBe(403);
    expect(await status(undefined, { method: 'GET' })).toBe(405);
    expect(await rows()).toEqual([]);
  });

  it('is absent for a host without a log and for an unknown one', async () => {
    expect(await status(entry, { host: 'c.example.test' })).toBe(404);
    expect(await status(entry, { host: 'd.example.test' })).toBe(404);
  });

  it('allows 10 requests a minute for a host and address', async () => {
    await fullWindow();
    const on = handler();
    const answers: number[] = [];
    for (let i = 0; i < 11; i++) answers.push(await status(entry, { on, ip: '198.51.100.1' }));
    expect(answers).toEqual([...Array(10).fill(204), 429]);
    expect(await status(entry, { on, ip: '198.51.100.2' })).toBe(204);
  });

  it('counts an IPv6 /64 network as one visitor, however it is written', async () => {
    await fullWindow();
    const on = handler();
    const answers: number[] = [];
    for (let i = 1; i <= 5; i++) answers.push(await status(entry, { on, ip: `2001:db8:1:1::${i}` }));
    for (let i = 1; i <= 6; i++) answers.push(await status(entry, { on, ip: `2001:0DB8:0001:0001:ffff:0:0:${i}` }));
    expect(answers).toEqual([...Array(10).fill(204), 429]);
    expect(await status(entry, { on, ip: '2001:db8:1:2::1' })).toBe(204);
  });

  it('counts an IPv4 address whole, also written as IPv6', async () => {
    await fullWindow();
    const on = handler();
    const answers: number[] = [];
    for (let i = 0; i < 10; i++) answers.push(await status(entry, { on, ip: '203.0.113.7' }));
    answers.push(await status(entry, { on, ip: '::ffff:203.0.113.7' }));
    expect(answers).toEqual([...Array(10).fill(204), 429]);
    expect(await status(entry, { on, ip: '::ffff:203.0.113.8' })).toBe(204);
    expect(await status(entry, { on, ip: '203.0.113.9' })).toBe(204);
  });

  it('shares the limit only between representations of the same mapped IPv4 address', async () => {
    await fullWindow();
    const on = handler();
    const write = (ip: string) => status({ ...entry, variant: OTHER_GROUP }, { on, host: 'b.example.test', ip });
    const answers: number[] = [];
    for (let i = 0; i < 10; i++) answers.push(await write('::ffff:c000:201'));
    expect(answers).toEqual(Array(10).fill(204));
    expect([await write('192.0.2.1'), await write('::ffff:c633:6402'), await write('0:0:0:0:0:ffff:c000:201')])
      .toEqual([429, 204, 429]);
  });

  it('does not count requests that never reach the database', async () => {
    const on = handler();
    const answers: number[] = [];
    for (let i = 0; i < 10; i++) answers.push(await status({ ...entry, variant: OTHER_GROUP }, { on, ip: '198.51.100.3' }));
    answers.push(await status(entry, { on, ip: '198.51.100.3' }));
    expect(answers).toEqual([...Array(10).fill(503), 204]);
  });

  it('stops reading a body without end', async () => {
    let cancelled = false;
    const body = new ReadableStream({
      pull: (stream) => new Promise<void>((done) => setTimeout(() => { stream.enqueue(new Uint8Array(400)); done(); }, 1)),
      cancel: () => { cancelled = true; },
    });
    const request = new Request(`https://${HOST}/_c/log`, { method: 'POST', headers: { origin: `https://${HOST}` }, body, duplex: 'half' } as RequestInit);
    const answer = await handler().fetch!(request as never, { CONSENT_LOG: db, CONSENT_LIMIT: limit } as never, ctx as never);
    expect([(answer as Response).status, cancelled]).toEqual([413, true]);
  });

  it.each(['/_c/log', '/_c/forget'])('keeps refusals of %s out of caches', async (path) => {
    for (const [method, origin, refusal] of [['POST', 'https://other.example.test', 403], ['GET', `https://${HOST}`, 405]] as const) {
      const request = new Request(`https://${HOST}${path}`, { method, headers: { origin } });
      const answer = (await handler().fetch!(request as never, {} as never, ctx as never)) as Response;
      expect([answer.status, answer.headers.get('cache-control')]).toEqual([refusal, 'no-store']);
    }
  });

  it('does not wait for a table another request never finished making', async () => {
    const on = handler();
    let batches = 0;
    const stuck = { prepare: (sql: string) => db.prepare(sql), batch: (list: D1PreparedStatement[]) => (batches++ ? db.batch(list) : new Promise(() => {})) };
    const env = { CONSENT_LOG: stuck, CONSENT_LIMIT: limit };
    void status(entry, { on, env });
    await expect.poll(() => batches).toBeGreaterThan(0);
    expect(await status(entry, { on, env })).toBe(204);
  });

  it('asks to try again when the database fails, and sets the table up on the next request', async () => {
    const on = handler();
    let down = true;
    const flaky = { prepare: (sql: string) => db.prepare(sql), batch: (list: D1PreparedStatement[]) => (down ? Promise.reject(new Error('D1 unavailable')) : db.batch(list)) };
    const env = { CONSENT_LOG: flaky, CONSENT_LIMIT: limit };
    const response = await send(entry, { on, env });
    expect([response.status, response.headers.get('cache-control')]).toEqual([503, 'no-store']);
    down = false;
    expect(await status(entry, { on, env })).toBe(204);
    expect(await status(entry, { env: { CONSENT_LIMIT: limit } })).toBe(503);
  });
});

describe('deletion by date', () => {
  const HOUR = 3_600_000;
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
  afterEach(() => { vi.useRealTimers(); });
  const pass = (ms: number) => vi.setSystemTime(Date.now() + ms);
  const fetchFile = async (on: ReturnType<typeof handler>, env: object, init?: RequestInit, host = HOST) =>
    (await on.fetch!(new Request(`https://${host}/_c/consent.js`, init) as never, env as never, ctx as never)) as Response;
  /** The database, counting what it is asked; `down` makes it fail. */
  const counted = () => {
    const state = { asked: 0, down: false };
    const ask = () => { state.asked++; if (state.down) throw new Error('D1 unavailable'); };
    const CONSENT_LOG = { prepare: (sql: string) => { ask(); return db.prepare(sql); }, batch: async (list: D1PreparedStatement[]) => { ask(); return db.batch(list); } };
    return { state, env: { CONSENT_LOG, CONSENT_LIMIT: limit } };
  };
  const aged = async () => {
    await status(entry, { on: handler() });
    await status({ ...entry, eventId: OTHER }, { on: handler() });
    await Promise.all(later);
    const age = (id: string, days: number) => db.prepare('UPDATE decisions SET received = ? WHERE event_id = ?').bind(Date.now() - days * DAY, id).run();
    await age(ID, 29);
    await age(OTHER, 31);
  };
  const kept = async () => { await Promise.all(later); return (await rows()).map((row) => row.event_id); };

  it.each([[undefined], [{ method: 'HEAD' }], [{ headers: { 'if-none-match': '"1.0.0"' } }]])('removes what is older than the days of the log when the file is fetched (%j)', async (init) => {
    await aged();
    await fetchFile(handler(), { CONSENT_LOG: db }, init);
    expect(await kept()).toEqual([ID]);
  });

  it('removes it when the file of a host without a banner is fetched', async () => {
    await aged();
    await fetchFile(handler(), { CONSENT_LOG: db }, undefined, 'c.example.test');
    expect(await kept()).toEqual([ID]);
  });

  it('removes it when a choice arrives', async () => {
    await aged();
    expect(await status({ ...entry, eventId: '00000000-0000-4000-8000-000000000003' })).toBe(204);
    expect((await kept()).sort()).toEqual([ID, '00000000-0000-4000-8000-000000000003']);
  });

  it('asks the database once in 24 hours', async () => {
    const on = handler();
    const { state, env } = counted();
    await fetchFile(on, env);
    await Promise.all(later);
    const once = state.asked;
    expect(once).toBeGreaterThan(0);
    pass(DAY - 1);
    await fetchFile(on, env);
    await Promise.all(later);
    expect(state.asked).toBe(once);
    pass(1);
    await fetchFile(on, env);
    await Promise.all(later);
    expect(state.asked).toBeGreaterThan(once);
  });

  it('serves the same file when the database fails, and tries again after an hour', async () => {
    const on = handler();
    const { state, env } = counted();
    state.down = true;
    const response = await fetchFile(on, env);
    expect([response.status, await response.text()]).toEqual([200, await (await fetchFile(handler(), { CONSENT_LOG: db })).text()]);
    await Promise.all(later);
    expect(state.asked).toBe(1);
    pass(HOUR - 1);
    await fetchFile(on, env);
    await Promise.all(later);
    expect(state.asked).toBe(1);
    pass(1);
    await fetchFile(on, env);
    await Promise.all(later);
    expect(state.asked).toBe(2);
  });

  it('waits a full hour after a delayed deletion failure', async () => {
    const on = handler();
    const run = vi.fn(async () => { pass(10_000); throw new Error('D1 unavailable'); });
    const prepare = vi.fn((sql: string) => sql.startsWith('DELETE') ? { bind: () => ({ run }) } : db.prepare(sql));
    const env = { CONSENT_LOG: { prepare, batch: (list: D1PreparedStatement[]) => db.batch(list) } };
    await fetchFile(on, env);
    await Promise.all(later);
    expect(run).toHaveBeenCalledTimes(1);
    prepare.mockClear();
    pass(HOUR - 10_000);
    await fetchFile(on, env);
    await Promise.all(later);
    expect(prepare).not.toHaveBeenCalled();
    pass(10_000);
    await fetchFile(on, env);
    await Promise.all(later);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('waits a full day after a delayed deletion ends', async () => {
    const on = handler();
    const run = vi.fn(async () => { pass(10_000); });
    const prepare = vi.fn((sql: string) => sql.startsWith('DELETE') ? { bind: () => ({ run }) } : db.prepare(sql));
    const env = { CONSENT_LOG: { prepare, batch: (list: D1PreparedStatement[]) => db.batch(list) } };
    await fetchFile(on, env);
    await Promise.all(later);
    expect(run).toHaveBeenCalledTimes(1);
    prepare.mockClear();
    pass(DAY - 10_000);
    await fetchFile(on, env);
    await Promise.all(later);
    expect(prepare).not.toHaveBeenCalled();
    pass(10_000);
    await fetchFile(on, env);
    await Promise.all(later);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('answers without waiting for the database', async () => {
    const stuck = { prepare: (sql: string) => db.prepare(sql), batch: () => new Promise(() => {}) };
    expect((await fetchFile(handler(), { CONSENT_LOG: stuck })).status).toBe(200);
    expect(later).toHaveLength(1);
  });

  it('serves the file without the database binding', async () => {
    expect((await fetchFile(handler(), {})).status).toBe(200);
    await expect(Promise.all(later)).resolves.toBeDefined();
  });

  it('asks nothing where no log is set up', async () => {
    const { state, env } = counted();
    const on = createHandler({ entries: [ENTRIES[2]!], files: { '1.0.0': '' } });
    expect((await fetchFile(on, env, undefined, 'c.example.test')).status).toBe(200);
    expect([state.asked, later.length]).toEqual([0, 0]);
  });
});

/** The released module does not know a log; this one stands for a version that does. */
const moduleOf = () => `${moduleFile('0.4.3')}/* logPath */`;
function instance(consentLog?: object) {
  const dir = mkdtempSync(join(tmpdir(), 'log-'));
  cpSync(example, dir, { recursive: true, filter: (path) => !path.endsWith('/dist') });
  const file = join(dir, 'instance.json');
  // The notation from before `hosting`, which stays valid.
  const { hosting: { type, ...place }, ...rest } = JSON.parse(readFileSync(file, 'utf8'));
  if (consentLog) writeFileSync(file, JSON.stringify({ ...rest, ...place, consentLog }));
  return dir;
}
const load = (dir: string) => loadInstance(dir, { moduleOf, compare: false });
const editBrand = (dir: string, edit: (brand: any) => void) => {
  const file = join(dir, 'brands', 'example.json');
  const brand = JSON.parse(readFileSync(file, 'utf8'));
  edit(brand);
  writeFileSync(file, JSON.stringify(brand));
};

describe('an instance with a consent log', () => {
  it('keeps decisions as long as the longest cookie, and no shorter', () => {
    const days = (consentLog: object) => load(instance(consentLog)).entries[0]!.log!.days;
    expect(days({ databaseId: DATABASE })).toBe(365);
    expect(days({ databaseId: DATABASE, days: 400 })).toBe(400);
    expect(() => days({ databaseId: DATABASE, days: 364 })).toThrow(/consentLog\.days: 364.*365/);
    expect(() => days({ databaseId: 'mine' })).toThrow(/databaseId/);
  });

  it('asks for the policy link in the instance for a built-in banner with a log', () => {
    const dir = instance({ databaseId: DATABASE });
    editBrand(dir, (brand) => delete brand.groups[1].consent.policyHref);
    expect(() => load(dir)).toThrow(/example\/app.*consentLog.*consent\.policyHref/);
  });

  it('stops check, build and publication with a module version that has no log', () => {
    expect(() => loadInstance(instance({ databaseId: DATABASE }))).toThrow(/consentLog: moduleVersion 0\.4\.3 .*raise moduleVersion/);
  });

  it('gives each banner host the hashes of everything it was ever shown, with the group', async () => {
    const dir = instance({ databaseId: DATABASE });
    await deploy(load(dir), async () => {});
    const old = textHashes(load(dir), 'shop.example.org').en!;
    editBrand(dir, (brand) => { brand.groups[0].consent.translations.en.consentModal.description = 'The new wording.'; });
    const loaded = load(dir);
    const { log } = loaded.entries.find((found) => found.host === 'shop.example.org')!;
    expect(log!.variants).toEqual(textHashes(loaded, 'shop.example.org'));
    expect(log!.variants.en).not.toBe(old);
    expect(log!.accepted).toEqual({ [old]: 'example/site-and-shop', [log!.variants.en!]: 'example/site-and-shop' });
    const app = loaded.entries.find((found) => found.host === 'app.example.org')!.log!;
    expect(Object.keys(app.accepted).sort()).toEqual(Object.values(app.variants).sort());
    expect(Object.values(app.accepted)).toEqual(['example/app', 'example/app']);
  });

  it('serves the log address and hashes, except on a preview and in the copy of the site', async () => {
    const loaded = load(instance({ databaseId: DATABASE }));
    const shop = loaded.entries.find((found) => found.host === 'shop.example.org')!;
    const served = workerFile(moduleOf(), shop);
    expect(served).toContain(`"logPath":"/_c/log","logVariants":${JSON.stringify(shop.log!.variants)}`);
    expect(served).toContain('logPath:undefined');
    expect(servedFiles(loaded).get('shop.example.org')).not.toContain('"logPath"');
    const on = createHandler({ entries: loaded.entries, files: { '0.4.3': moduleOf() } });
    const response = (await on.fetch!(new Request('https://shop.example.org/_c/consent.js') as never, {} as never, ctx as never)) as Response;
    expect(await response.text()).toBe(served);
  });

  it('writes the database and the limit into the Worker config, and no schedule', () => {
    const out = mkdtempSync(join(tmpdir(), 'log-out-'));
    const config = build(load(instance({ databaseId: DATABASE })), out);
    expect(JSON.parse(readFileSync(join(out, 'wrangler.jsonc'), 'utf8'))).toMatchObject({
      d1_databases: [{ binding: 'CONSENT_LOG', database_id: DATABASE }],
      ratelimits: [{ name: 'CONSENT_LIMIT', namespace_id: expect.stringMatching(/^[1-9]\d*$/), simple: { limit: 10, period: 60 } }],
    });
    expect(config).not.toHaveProperty('triggers');
    expect(readFileSync(join(out, 'worker.ts'), 'utf8')).toContain('"accepted":');
  });
});

describe('a consent log for chosen groups', () => {
  const listed = (groups: string[]) => instance({ databaseId: DATABASE, groups });
  const files = (dir: string) => new Map(load(dir).entries.map((one) => [one.host, workerFile(moduleOf(), one)]));

  it('changes the file of the listed group only, in both notations', async () => {
    const before = files(instance()), one = files(listed(['example/app']));
    expect([...before].filter(([host, file]) => one.get(host) !== file).map(([host]) => host)).toEqual(['app.example.org']);
    expect(one.get('app.example.org')).toBe(files(instance({ databaseId: DATABASE })).get('app.example.org'));
    const dir = instance();
    const file = join(dir, 'instance.json');
    const { hosting, ...rest } = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...rest, hosting: { ...hosting, databaseId: DATABASE }, consentLog: { groups: ['example/app'] } }));
    expect(files(dir)).toEqual(one);
  });

  it('has no log route on the other hosts', async () => {
    const on = createHandler({ entries: load(listed(['example/app'])).entries, files: { '0.4.3': moduleOf() } });
    const env = { CONSENT_LIMIT: limit };
    expect(await status(entry, { on, env, host: 'shop.example.org' })).toBe(404);
    expect(await status('x', { on, env, host: 'app.example.org' })).toBe(400);
  });

  it('names the log in a missing policy link of the listed groups only', () => {
    const dir = listed(['example/site-and-shop']);
    editBrand(dir, (brand) => delete brand.groups[1].consent.policyHref);
    // A built-in banner needs the link with or without a log.
    expect(() => load(dir)).toThrow(/example\/app.*Invalid site consent config/);
    expect(() => load(dir)).not.toThrow(/consentLog/);
  });

  it('keeps decisions as long as the longest cookie of any group', () => {
    const dir = listed(['example/app']);
    editBrand(dir, (brand) => { brand.groups[1].consent.cookie.days = 30; });
    expect(load(dir).entries.find((one) => one.log)!.log!.days).toBe(365);
  });

  it('stops at a group that is not there, one without a banner and an empty list', () => {
    expect(() => load(listed(['example/ap']))).toThrow('consentLog.groups: example/ap is not a group of this instance');
    const dir = listed(['example/app']);
    editBrand(dir, (brand) => { brand.groups[1].consent.tools = []; delete brand.groups[1].sites[0].gtmId; });
    expect(() => load(dir)).toThrow('consentLog.groups: example/app shows no banner');
    expect(() => load(listed([]))).toThrow(/groups/);
  });
});

it('writes the same bytes as before for an instance without a log', () => {
  const out = mkdtempSync(join(tmpdir(), 'bytes-'));
  const client = loadInstance(example);
  build(client, out);
  const hash = (...path: string[]) => createHash('sha256').update(readFileSync(join(out, ...path), 'utf8').replace(/from '[^']*\/src\//g, "from 'src/")).digest('hex').slice(0, 16);
  expect([hash('worker.ts'), hash('wrangler.jsonc')]).toEqual(['451473100c0f8f54', '388f21e82a03e5de']);
  expect(Object.fromEntries(client.entries.map(({ host }) => [host, hash('hosts', host, '_c/consent.js')]))).toEqual({
    'example.org': '1a24d4667ac3ae14', 'www.example.org': '1a24d4667ac3ae14', 'shop.example.org': '8c2e7d99479b1ec1', 'app.example.org': 'afc9a9a91664e5e4',
  });
});
