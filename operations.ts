// What the panel, the command line and agents do with an instance directory. Every publication leaves publications/NNNN.json.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { build, deploy, hostingOf, instanceFile, loadInstance, moduleFile, servedFiles, workerOf, type Instance, type WorkerConfig } from './cookiestack-edge/scripts/instance.ts';
import { CONSENT_PATH, UUID, workerFile, type Entry } from './cookiestack-edge/src/compose.ts';
import { requirePolicyHref, resolveSite, type SiteConsentConfig } from './packages/site-consent/src/config.ts';
import { CONSENT_TEXT_REVISION, consentTranslation } from './packages/site-consent/src/text.ts';
import { cloudflare, ensureRoutes, inspectRoutes, json } from './cloudflare.ts';
import { nameOf, standInNew, unfilled } from './google.ts';
import { gtmApi, WRITE } from './gtm/api.ts';
import { admit, contentOf, filesOf as readDraft, type LicenseOptions } from './licensing/limit.ts';
import { applyContainer, containersOf, describe, diff, jobsOf, loadTemplate, loadTracking, planContainer, readLive, type Api, type Brand, type Entity } from './gtm/lib.js';

export { brandFile, hostingOf, instanceFile, readTexts, type Instance } from './cookiestack-edge/scripts/instance.ts';
export { Brand as Tracking, type Api } from './gtm/lib.js';
export type { Entry };

type Database = { account_id: string; databaseId: string };
type Row = Record<string, unknown>;
export type Targets = {
  live?: boolean; gtm: Api; analytics?: Api; secret: (entry: string) => string; deployBanner: (config: WorkerConfig, entries: Entry[]) => Promise<void>; fetch: typeof fetch;
  /** One statement on the consent log of an instance; without it the log cannot be read. */
  log?: (sql: string, params: string[], database: Database) => Promise<Row[]>;
  /** What the routes of the Worker still need; only the real accounts have routes. */
  routes?: (config: WorkerConfig) => ReturnType<typeof inspectRoutes>;
};
type Container = { brand: string; kind: 'web' | 'server'; container: string };
export type Step = ({ kind: 'banner' } | Container) & { state: 'waiting' | 'done' | 'failed' | 'unknown'; error?: string };
type Created = Container & { tag: string[]; trigger: string[] };
export type Publication = { live?: boolean; number: number; author: string; time: string; files: Record<string, string>; sameMeaning?: boolean; creates: Created[]; steps: Step[]; proven?: string[] };

const LOCK = 'consent-lock.json';
const TEXTS = 'consent-texts.json';
const folder = (dir: string) => join(dir, 'publications');
const stamp = (n: number) => String(n).padStart(4, '0');
const fail = (message: string): never => { throw new Error(message); };
const finished = (p: Publication) => p.steps.every((step) => step.state === 'done');

export const history = (dir: string): Publication[] => !existsSync(folder(dir)) ? [] : readdirSync(folder(dir))
  .filter((name) => /^\d+\.json$/.test(name)).map((name) => JSON.parse(readFileSync(join(folder(dir), name), 'utf8')) as Publication).sort((a, b) => a.number - b.number);

function save(dir: string, publication: Publication) {
  const file = join(folder(dir), `${stamp(publication.number)}.json`);
  writeFileSync(`${file}.tmp`, JSON.stringify(publication, null, 2));
  renameSync(`${file}.tmp`, file);
}

/** Loads and checks the files of a draft or of a snapshot, as the instance in `dir` with its record of who was asked. */
function load(dir: string, files: Publication['files'], record: { compare?: boolean; sameMeaning?: boolean } = {}) {
  const copy = mkdtempSync(join(tmpdir(), 'trackstack-'));
  try {
    mkdirSync(join(copy, 'brands'));
    for (const [name, text] of Object.entries(files)) writeFileSync(join(copy, name), text);
    for (const record of [LOCK, TEXTS]) if (existsSync(join(dir, record))) copyFileSync(join(dir, record), join(copy, record));
    const loaded: Instance = { ...loadInstance(copy, record), dir: resolve(dir) };
    const brands = loadTracking(copy);
    const creates: Created[] = [...brands.values()].flatMap((brand) => jobsOf(brand).map(([kind, container]) => {
      if (kind === 'server' && !brand.capi_token_entry) fail(`${brand.source_brand}: server container needs capi_token_entry`);
      const want = loadTemplate(kind, brand, { capi_token: '' });
      const names = (list: Entity[] = []) => list.map((entity) => entity.name as string);
      return { brand: brand.source_brand, kind, container, tag: names(want.tag), trigger: names(want.trigger) };
    }));
    return { loaded, brands, creates };
  } catch (error) {
    throw new Error((error as Error).message.split(copy).join(dir));
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

/** The simulator and the real accounts each have their own past. */
const sameTarget = (all: Publication[], targets: Targets) => all.filter(p => Boolean(p.live) === Boolean(targets.live));

/** What may be live before publication `number`: the last finished one and every attempt after it. */
function before(all: Publication[], number: number) {
  const earlier = all.filter((p) => p.number < number);
  return earlier.slice(Math.max(0, earlier.findLastIndex(finished)));
}

/** Tags and triggers TrackStack made in a container that the new files no longer make. */
function removed(earlier: Publication[], creates: Created[], container: string) {
  const names = (list: Created[], kind: 'tag' | 'trigger') => list.filter((c) => c.container === container).flatMap((c) => c[kind]);
  const gone = (kind: 'tag' | 'trigger') => { const kept = new Set(names(creates, kind)); return [...new Set(names(earlier.flatMap((p) => p.creates), kind))].filter((name) => !kept.has(name)); };
  return { tag: gone('tag'), trigger: gone('trigger') };
}

const tools = (files: Publication['files']) => Object.entries(files).filter(([name]) => name.startsWith('brands/')).flatMap(([, text]) => {
  const { id, groups } = JSON.parse(text);
  return (groups as any[]).flatMap((group) => (group.consent.tools ?? []).map((tool: string) => `${id}/${group.id}:${tool}`));
});

/** Banner first, so it asks before a new tag can run; last when a tool is taken away. */
function stepsOf(earlier: Publication[], files: Publication['files'], creates: Created[], banner: boolean): Step[] {
  const known = [...creates, ...earlier.flatMap((p) => p.creates).filter((c) => { const gone = removed(earlier, creates, c.container); return gone.tag.length + gone.trigger.length; })];
  const containers = [...new Map(known.map(({ brand, kind, container }) => [`${kind} ${brand} ${container}`, { brand, kind, container }])).values()]
    .sort((a, b) => Number(a.kind === 'server') - Number(b.kind === 'server'));
  const kept = new Set(tools(files));
  const shrinks = earlier.some((p) => tools(p.files).some((tool) => !kept.has(tool)));
  const first: { kind: 'banner' }[] = banner ? [{ kind: 'banner' }] : [];
  return (shrinks ? [...containers, ...first] : [...first, ...containers]).map((step) => ({ ...step, state: 'waiting' }));
}

/** What one container should hold and lose; a brand that left it only loses. */
function wantOf(brands: Map<string, Brand>, step: Container, gone: ReturnType<typeof removed>, secret: (entry: string) => string) {
  const found = brands.get(step.brand);
  const brand = found && jobsOf(found).some(([kind, container]) => kind === step.kind && container === step.container) ? found : undefined;
  const own = step.kind === 'web' ? brand?.retire : undefined;
  return {
    want: brand ? loadTemplate(step.kind, brand, step.kind === 'server' ? { capi_token: secret(brand.capi_token_entry!) } : {}) : {},
    retire: { tag: [...new Set([...own?.tag ?? [], ...gone.tag])], trigger: [...new Set([...own?.trigger ?? [], ...gone.trigger])] },
  };
}

/** Remembers every secret read and masks it in messages, also when a message was cut in the middle of it. */
function guarded(targets: Targets) {
  const secrets: string[] = [];
  return {
    secret: (entry: string) => { const value = targets.secret(entry); secrets.push(value); return value; },
    mask: (error: unknown) => secrets.reduce((text, secret) => { const at = text.indexOf(secret.slice(0, 8)); return at < 0 ? text : `${text.slice(0, at)}***`; }, (error as Error).message),
  };
}

const pathOf = (containers: Map<string, { path: string }>, id: string) => containers.get(id)?.path ?? fail(`${id} is not visible to the service account`);

/** `sameMeaning` accepts changed consent texts under a published revision, for a fix such as a typo. */
export function check(dir: string, { sameMeaning }: { sameMeaning?: boolean } = {}): { problems: string[]; warnings: string[] } {
  try {
    return { problems: [], warnings: load(dir, readDraft(dir), { sameMeaning }).loaded.warnings };
  } catch (error) {
    return { problems: [(error as Error).message], warnings: [] };
  }
}

/** The files with a stand-in for the database of the consent log that `publish` is still going to make, so they load before it does. */
export function standInDatabase(files: Publication['files']): Publication['files'] {
  let instance;
  try { instance = JSON.parse(files['instance.json']!); } catch { return files; }
  if (!instance.consentLog || instance.hosting?.type !== 'cloudflare' || instance.hosting.databaseId) return files;
  return { ...files, 'instance.json': JSON.stringify({ ...instance, hosting: { ...instance.hosting, databaseId: '00000000-0000-0000-0000-000000000000' } }) };
}

/** `inspectRoutes` for the draft, before anything is written; undefined when there are no routes to look at. */
export async function draftRoutes(dir: string, targets: Targets) {
  if (!targets.routes) return;
  const { loaded } = load(dir, standInNew(standInDatabase(readDraft(dir))), { compare: false });
  if (!loaded.entries.length || hostingOf(loaded.instance).type !== 'cloudflare') return;
  const out = mkdtempSync(join(tmpdir(), 'trackstack-'));
  try {
    return await targets.routes(build(loaded, out)!);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

/** The hosts and brands of saved files, whatever the draft holds by now. */
export const loadFiles = (dir: string, files: Publication['files']) => load(dir, files, { compare: false });

/** What a publication of the draft would change in each container, as `describe` lines: names, never values. */
export async function plan(dir: string, targets: Targets) {
  const files = readDraft(dir), all = history(dir);
  const { loaded, brands, creates } = loadFiles(dir, standInNew(standInDatabase(files)));
  const earlier = before(sameTarget(all, targets), Infinity), { secret, mask } = guarded(targets);
  try {
    const steps = stepsOf(earlier, files, creates, loaded.entries.length > 0);
    if (steps.every(s => s.kind === 'banner')) return [];
    const containers = await containersOf(targets.gtm);
    const out: (Container & { changes: string[] })[] = [];
    for (const step of steps) {
      if (step.kind === 'banner') continue;
      const { want, retire } = wantOf(brands, step, removed(earlier, creates, step.container), secret);
      // A container that `publish` is still going to make starts empty.
      const made = step.container === 'new', brand = brands.get(step.brand)!;
      const changes = [
        ...made ? [`+ container "${nameOf(brand, step.kind)}"`] : [],
        ...step.kind === 'web' && brand.ga4_measurement_id === 'new' ? [`+ Analytics property "${nameOf(brand, 'ga4_measurement_id')}"`] : [],
        ...(made ? diff(want, {}) : await planContainer(targets.gtm, pathOf(containers, step.container), want, retire)).map(describe),
      ];
      out.push({ brand: step.brand, kind: step.kind, container: step.container, changes });
    }
    return out;
  } catch (error) {
    throw new Error(mask(error));
  }
}

const running = new Set<string>();
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; } };

/** One publication of an instance at a time, across processes; the lock of a dead one is dropped. */
async function locked<T>(dir: string, work: () => Promise<T>) {
  mkdirSync(folder(dir), { recursive: true });
  const lock = join(resolve(folder(dir)), '.lock');
  const owner = existsSync(lock) ? Number(readFileSync(lock, 'utf8')) : 0;
  if (owner && !(owner === process.pid ? running.has(lock) : alive(owner))) rmSync(lock, { force: true });
  try { writeFileSync(lock, String(process.pid), { flag: 'wx' }); } catch { fail('Another publication of this instance is already running; try again when it ends.'); }
  running.add(lock);
  try { return await work(); } finally { running.delete(lock); rmSync(lock, { force: true }); }
}

/**
 * Publishes the draft, or with `resume` finishes the latest publication from its snapshot. A failed step stops it and is returned, not thrown.
 * A live publication the license does not cover throws `LicenseRequired` before the first step.
 */
export function publish(dir: string, targets: Targets, { author, sameMeaning, resume, onStep, license }: { author: string; sameMeaning?: boolean; resume?: number; onStep?: (step: Step) => void; license?: LicenseOptions }) {
  return locked(dir, async () => {
    const all = history(dir), latest = all.at(-1);
    if (resume !== undefined && latest?.number !== resume) fail(`Only the latest publication (${latest?.number ?? 'none'}) can be resumed.`);
    const snapshot = resume === undefined ? undefined : latest;
    if (snapshot && Boolean(snapshot.live) !== Boolean(targets.live)) fail('Publication target changed');
    const files = snapshot?.files ?? readDraft(dir);
    const missing = unfilled(files).map(({ name, path, field }) => `${name}: ${path[0]}[${path[1]}]${path.length > 2 ? `.${path[2]}[${path[3]}]` : ''}.${field}`);
    if (missing.length) fail(`Still "new": ${missing.join(', ')}. Write the ids there, or run \`npm run trackstack -- publish\`, which makes them.`);
    const { loaded, brands, creates } = load(dir, files, { sameMeaning: snapshot ? snapshot.sameMeaning : sameMeaning });
    // Files are uploaded by hand: only the containers are published.
    const banner = loaded.entries.length > 0 && hostingOf(loaded.instance).type === 'cloudflare';
    // A rehearsal is free, and a resumed publication was admitted when it started.
    if (targets.live && !snapshot) await admit(dir, contentOf(files), { ...license, write: true });
    const number = snapshot?.number ?? (latest?.number ?? 0) + 1;
    const earlier = before(sameTarget(all, targets), number);
    const publication = snapshot ?? { ...(targets.live && { live: true }), number, author, time: new Date().toISOString(), files, ...(sameMeaning && { sameMeaning }), creates, steps: stepsOf(earlier, files, creates, banner) };
    save(dir, publication);
    const { secret, mask } = guarded(targets);
    let containers: Awaited<ReturnType<typeof containersOf>> | undefined;
    for (const step of publication.steps.filter((s) => s.state !== 'done')) {
      // Stays `unknown` on disk if the process dies here.
      step.state = 'unknown';
      delete step.error;
      save(dir, publication);
      onStep?.(step);
      try {
        if (step.kind === 'banner') await deploy(loaded, (config) => targets.deployBanner(config, loaded.entries), { archive: Boolean(targets.live) });
        else {
          containers ??= await containersOf(targets.gtm);
          const { want, retire } = wantOf(brands, step, removed(earlier, publication.creates, step.container), secret);
          await applyContainer(targets.gtm, pathOf(containers, step.container), want, { publish: true, stamp: stamp(number) }, retire);
        }
        step.state = 'done';
      } catch (error) {
        step.state = 'failed';
        step.error = mask(error);
      }
      save(dir, publication);
      onStep?.(step);
      if (step.error !== undefined) break;
    }
    return publication;
  });
}

const parsed = (files: Publication['files']) => Object.fromEntries(Object.entries(files).map(([name, text]) => { try { return [name, JSON.parse(text)]; } catch { return [name, text]; } }));

/** The file a host must answer with once its entry is published. */
export const liveFile = (entry: Pick<Entry, 'version' | 'settings' | 'hosts' | 'ownCookieBefore' | 'log'>) => workerFile(moduleFile(entry.version), entry);

/** Whether each host and container holds what the last finished publication made, and whether the draft moved on. */
export async function status(dir: string, targets: Targets) {
  const all = sameTarget(history(dir), targets), last = all.findLast(finished);
  if (!last) return { published: undefined, draft: true, banner: [], containers: [] };
  const draft = !isDeepStrictEqual(parsed(readDraft(dir)), parsed(last.files));
  const { loaded, brands } = load(dir, last.files, { compare: false });
  const banner = await Promise.all(loaded.entries.map(async (entry) => {
    const { host, version } = entry;
    const response = await targets.fetch(`https://${host}${CONSENT_PATH}`).catch(() => null);
    // Our Worker marks what it serves, so without the header the request never reached it.
    const answers = Boolean(response?.headers.has('x-cookiestack'));
    const matches = response?.headers.get('x-cookiestack') === version && (await response.text()) === liveFile(entry);
    return { host, matches, answers };
  }));
  const { secret, mask } = guarded(targets);
  const containers: (Container & { matches: boolean })[] = [];
  try {
    if (last.steps.every(s => s.kind === 'banner')) return { published: last.number, draft, banner, containers };
    const found = await containersOf(targets.gtm);
    for (const step of last.steps) {
      if (step.kind === 'banner') continue;
      const { want, retire } = wantOf(brands, step, removed(before(all, last.number), last.creates, step.container), secret);
      const matches = (await planContainer(targets.gtm, pathOf(found, step.container), want, retire)).length === 0;
      containers.push({ brand: step.brand, kind: step.kind, container: step.container, matches });
    }
  } catch (error) {
    throw new Error(mask(error));
  }
  return { published: last.number, draft, banner, containers };
}

/** Where each tracking entry sends its events, as the web template takes it. */
export const serversOf = (tracking: { domain?: string; sgtm_url?: string }[]) => [...new Set(tracking.map((one) => one.sgtm_url ?? `https://t.${one.domain}`))];

/** A Google Tag server container answers `ok` on /healthy. */
export const answers = async (server: string, get: typeof fetch) => {
  const response = await get(`${server.replace(/\/$/, '')}/healthy`).catch(() => null);
  return Boolean(response?.ok) && (await response!.text().catch(() => '')).trim() === 'ok';
};

/** Google tags of a published web container that are not ours: they send to Google directly, past the server. */
export async function foreignTags(brands: Map<string, Brand>, get: Api) {
  if (!brands.size) return [];
  const containers = await containersOf(get), all = [...brands.values()];
  const found = await Promise.all([...new Set(all.map((brand) => brand.web))].map(async (web) => {
    const ours = new Set(all.filter((brand) => brand.web === web).flatMap((brand) => loadTemplate('web', brand, {}).tag!.map((tag) => tag.name)));
    return ((await readLive(get, containers.get(web)!.path)).tag ?? [])
      .filter((tag) => ['dest_ga', 'googtag'].includes(tag.type) && !ours.has(tag.name) && tag.parameter?.some((p: { key: string; value?: string }) => ['tagId', 'destinationId'].includes(p.key) && p.value?.startsWith('G-')))
      .map((tag) => ({ web, name: tag.name as string }));
  }));
  return found.flat();
}

/** Tags of a published server container that forward to Google Analytics next to ours, so an event may count twice. */
export async function secondForwards(brands: Map<string, Brand>, get: Api) {
  const all = [...brands.values()].filter((brand) => brand.server);
  if (!all.length) return [];
  const containers = await containersOf(get);
  const found = await Promise.all([...new Set(all.map((brand) => brand.server!))].map(async (server) => {
    const ours = new Set(all.filter((brand) => brand.server === server).flatMap((brand) => loadTemplate('server', brand, { capi_token: '-' }).tag!.map((tag) => tag.name)));
    return ((await readLive(get, containers.get(server)!.path)).tag ?? [])
      .filter((tag) => tag.type === 'sgtmgaaw' && !tag.paused && !ours.has(tag.name)).map((tag) => ({ server, name: tag.name as string }));
  }));
  return found.flat();
}

/** The banner file of `host` as the draft would serve it. */
export const preview = (dir: string, host: string) => servedFiles(loadInstance(dir, { compare: false })).get(host) ?? fail(`${host}: not a host of this instance`);

/** The ready texts for the group of `host`, to put in its `consent`; `revision` keeps the consent number visitors already have. */
export function bannerTexts(dir: string, host: string, langs: ('pl' | 'en')[]) {
  const all = loadInstance(dir, { compare: false }).entries;
  const members = all.find((entry) => entry.host === host)?.hosts ?? fail(`${host}: not a host of this instance`);
  const sites = all.filter((entry) => entry.settings && members.includes(entry.host)).map((entry) => resolveSite(entry.settings as SiteConsentConfig));
  const { translations, revision = 0, cookie, policyHref, tools } = sites[0]!;
  requirePolicyHref({ ...sites[0]!, translations: undefined });
  const input = { tools, umami: sites.some((site) => site.umami), sgtm: sites.some((site) => site.sgtmOrigins.length), cookieName: cookie.name, policyHref: policyHref ?? '' };
  return {
    translations: Object.fromEntries(langs.map((lang) => [lang, consentTranslation({ lang, ...input })])),
    revision: revision + (translations ? 0 : CONSENT_TEXT_REVISION),
  };
}

/** A caller that checked the settings can pass the same snapshot instead of reading the directory again. */
type LogSource = string | Instance['instance'];
function logOf(source: LogSource, targets: Targets, consentId: string) {
  const instance = instanceFile.parse(typeof source === 'string' ? JSON.parse(readFileSync(join(source, 'instance.json'), 'utf8')) : source);
  const { account_id, databaseId } = workerOf(instance);
  if (!instance.consentLog) fail('instance.json has no consentLog');
  const database = { account_id, databaseId: databaseId! };
  const run = targets.log ?? fail('These targets cannot read the consent log');
  const id = consentId.toLowerCase();
  if (!UUID.test(id)) fail('consentId: the whole id from the consent cookie');
  return (sql: string) => run(sql, [id], database);
}

const PERSON = 'FROM decisions WHERE consent_id = ?';
const select = async (query: ReturnType<typeof logOf>) =>
  (await query(`SELECT event_id, consent_id, host, grp, variant, purposes, action, received ${PERSON} ORDER BY received, event_id`))
    .map((row) => ({ ...row, purposes: String(row.purposes).split(',').filter(Boolean), received: new Date(Number(row.received)).toISOString() }) as Decision);
export type Decision = { event_id: string; consent_id: string; host: string; grp: string; variant: string; purposes: string[]; action: string; received: string };

/** What the log holds about one person across all groups, oldest first. */
export const decisionsOf = async (source: LogSource, targets: Targets, consentId: string) => select(logOf(source, targets, consentId));

/** Removes those decisions, reads again to be sure and returns how many went. */
export async function eraseDecisions(source: LogSource, targets: Targets, consentId: string) {
  const query = logOf(source, targets, consentId);
  const removed = await query(`DELETE ${PERSON} RETURNING event_id`);
  const left = await select(query);
  if (left.length) fail(`${left.length} entries are still there`);
  return removed.length;
}

/** Upload the Worker; its routes are a separate matter. */
async function uploadWorker(token: string, config: WorkerConfig, entries: Entry[]) {
  const { build: bundle } = await import('esbuild');
  const { account_id, name, compatibility_date, logpush, observability, d1_databases, ratelimits } = config;
  // An upload replaces the bindings of the one before.
  const bindings = d1_databases && [
    ...d1_databases.map(({ binding, database_id }) => ({ type: 'd1', name: binding, id: database_id })),
    ...ratelimits!.map(({ name: limiter, ...limit }) => ({ type: 'ratelimit', name: limiter, ...limit })),
  ];
  const { outputFiles } = await bundle({
    stdin: { resolveDir: join(import.meta.dirname, 'cookiestack-edge/src'), contents:
      `import {createHandler} from './handler.ts'; import {FILES} from './versions.ts';
       export default createHandler({entries:${JSON.stringify(entries)}, files:FILES});` },
    bundle: true, write: false, format: 'esm', loader: { '.txt': 'text' }, logLevel: 'silent',
  });
  const body = new FormData();
  body.set('metadata', JSON.stringify({ main_module: 'worker.js', compatibility_date, logpush, observability, bindings }));
  body.set('worker.js', new Blob([outputFiles[0].text], { type: 'application/javascript+module' }), 'worker.js');
  const script = `${account_id}/workers/scripts/${name}`;
  await cloudflare(token, `accounts/${script}`, { method: 'PUT', body });
}

export function liveTargets({ gtmKey, cloudflareToken, secret }: { gtmKey: string; cloudflareToken: string; secret: Targets['secret'] }): Targets {
  const google = (scopes: string[], base?: string): Api => {
    let api: Api;
    return async (...args) => {
      try {
        api ??= gtmApi(gtmKey, scopes, { base });
        return await api(...args);
      } catch (error) {
        // Google reports a used up quota as 403; only the number leaves here, so it becomes a 429.
        const quota = /rateLimitExceeded|userRateLimitExceeded|quotaExceeded/.test((error as Error)?.message);
        const status = quota ? 429 : Number((error as { status?: number })?.status) || 0;
        throw Object.assign(new Error(`Google -> ${status}`), { status });
      }
    };
  };
  const get = ((url) => fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10000) })) as typeof fetch;
  return {
    live: true, secret, fetch: get,
    async deployBanner(config, entries) {
      await uploadWorker(cloudflareToken, config, entries);
      await ensureRoutes(cloudflareToken, config, get);
    },
    routes: (config) => inspectRoutes(cloudflareToken, config, get),
    async log(sql, params, { account_id, databaseId }) {
      const result = await cloudflare(cloudflareToken, `accounts/${account_id}/d1/database/${databaseId}/query`, { ...json('POST', { sql, params }), signal: AbortSignal.timeout(10000) });
      return result?.[0]?.results ?? fail('Cloudflare D1: no result');
    },
    gtm: google(WRITE),
    analytics: google(['https://www.googleapis.com/auth/analytics.edit'], 'https://analyticsadmin.googleapis.com/v1beta/'),
  };
}
