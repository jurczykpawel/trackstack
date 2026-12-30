// One command for the banner and the measurement of an instance: npm run trackstack -- check|plan|publish|status --instance <directory>
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { cloudflare, databaseName, ensureDatabase, findDatabase, inspectRoutes } from './cloudflare.ts';
import { build, hostingOf, loadInstance, serverSteps, servedFiles, type Instance } from './cookiestack-edge/scripts/instance.ts';
import { CONSENT_PATH } from './cookiestack-edge/src/compose.ts';
import { brandsIn, chooseAccounts, makeMissing, newProblems, serverConfigs, standInNew } from './google.ts';
import { bwSecret, serviceAccountKey } from './gtm/api.ts';
import { containersOf, jobsOf, type Brand } from './gtm/lib.ts';
import { admit, contentOf, filesOf } from './licensing/limit.ts';
import { chooseMeta, pixelNotes } from './meta.ts';
import { answers, check, foreignTags, history, liveFile, liveTargets, loadFiles, plan, publish, secondForwards, serversOf, standInDatabase, status, type Step } from './operations.ts';

const USAGE = 'Usage: npm run trackstack -- check|plan|publish|status|server-config --instance <directory> [check, publish: --same-meaning] [publish: --resume] [server-config: --json]';
const { positionals: [command], values } = parseArgs({ allowPositionals: true, options: { instance: { type: 'string' }, 'same-meaning': { type: 'boolean' }, resume: { type: 'boolean' }, json: { type: 'boolean' } } });
const sameMeaning = values['same-meaning'];
const token = process.env.CLOUDFLARE_API_TOKEN ?? '';

const secrets = new Map<string, string>();
const variable = (entry: string) => `TRACKSTACK_SECRET_${entry.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
function secret(entry: string) {
  const found = secrets.get(entry) ?? process.env[variable(entry)] ?? bwSecret(entry);
  secrets.set(entry, found);
  return found;
}
function googleKey() {
  const key = serviceAccountKey();
  // A parser quotes what it could not read, so its message goes nowhere.
  try { if (JSON.parse(key).client_email) return key; } catch { /* said below */ }
  throw new Error('not the JSON key of a service account');
}

/** What the files of a draft or a snapshot make publication use; a file that does not parse is left to `check`. */
function needs(dir: string, files?: Record<string, string>) {
  const read = (name: string) => { try { return JSON.parse(files?.[name] ?? readFileSync(join(dir, name), 'utf8')); } catch { return {}; } };
  const instance = read('instance.json');
  const names = files ? Object.keys(files).filter((name) => name.startsWith('brands/')) : readdirSync(join(dir, 'brands')).filter((name) => name.endsWith('.json')).map((name) => `brands/${name}`);
  const brands = names.map(read);
  const banner = Boolean(instance.moduleOnlyHosts?.length) || brands.some((brand) => brand.groups?.length);
  const tracking: { web: string; server?: string; domain?: string; sgtm_url?: string; meta_pixel_id?: string; capi_token_entry?: string }[] = brands.flatMap((brand) => brand.tracking ?? []);
  return { instance, tracking, banner, worker: banner && !['files', 'server'].includes(instance.hosting?.type) };
}

/** The directory with a stand-in for the database that `publish` is going to make; other commands keep asking for it. */
function withDatabase<T>(dir: string, work: (at: string, missing: boolean) => T): T {
  const { instance } = needs(dir), text = JSON.stringify(instance), brands = brandsIn(dir);
  const standIn = standInDatabase({ 'instance.json': text })['instance.json']!, filled = standInNew(brands);
  if (standIn === text && Object.keys(brands).every((name) => filled[name] === brands[name])) return work(dir, false);
  const copy = mkdtempSync(join(tmpdir(), 'trackstack-'));
  try {
    mkdirSync(join(copy, 'brands'));
    for (const [name, content] of Object.entries(filled)) writeFileSync(join(copy, name), content);
    for (const name of ['consent-lock.json', 'consent-texts.json']) {
      if (existsSync(join(dir, name))) copyFileSync(join(dir, name), join(copy, name));
    }
    writeFileSync(join(copy, 'instance.json'), standIn);
    return work(copy, standIn !== text);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

function checkFiles(dir: string) {
  return withDatabase(dir, (at, missing) => {
    const result = check(at, { sameMeaning });
    if (missing) result.warnings.push(`consentLog: no database yet; \`publish\` makes ${databaseName(needs(dir).instance.hosting.worker)} and names it in instance.json`);
    return { problems: [...newProblems(brandsIn(dir)), ...result.problems.map((problem) => problem.split(at).join(dir))], warnings: result.warnings };
  });
}

/** Everything that can be known without writing anything, all of it at once. */
async function preflight(dir: string, snapshot?: Record<string, string>, draft = !snapshot) {
  const { tracking, worker, instance } = needs(dir, snapshot);
  const problems: string[] = [];
  const attempt = async (what: (message: string) => string, run: () => unknown) => {
    try { await run(); return true; } catch (error) { problems.push(what((error as Error).message)); return false; }
  };
  let files = true;
  if (draft) {
    const found = checkFiles(dir);
    for (const warning of found.warnings) console.warn(`warning: ${warning}`);
    problems.push(...found.problems);
    files = !found.problems.length;
  }
  // The real directory: the proofs of what was published lie there. A resumed publication was admitted when it started.
  if (command === 'publish' && draft && files) await attempt((message) => message, () => admit(dir, contentOf(filesOf(dir))));
  let gtmKey = '';
  if (tracking.length) await attempt(() => 'Google: set GTM_SA_KEY to the service account key (JSON) or GTM_SA_BW_ENTRY to the Bitwarden entry holding it', () => { gtmKey = googleKey(); });
  for (const entry of new Set(tracking.filter((one) => one.capi_token_entry && (one.server || one.meta_pixel_id === 'new')).map((one) => one.capi_token_entry!))) {
    await attempt(() => `Meta: set ${variable(entry)} to the Conversions API token (or unlock Bitwarden with the entry "${entry}")`, () => secret(entry));
  }
  const targets = liveTargets({ gtmKey, cloudflareToken: token, secret });
  if (worker && command === 'publish') {
    if (!token) problems.push('Cloudflare: set CLOUDFLARE_API_TOKEN (Workers Scripts: Edit; for new hosts Workers Routes: Edit and Zone: Read; for the consent log D1: Edit)');
    else if (instance.hosting) {
      const { account_id, worker: name, databaseId } = instance.hosting;
      await attempt((message) => `Cloudflare: the token cannot use account ${account_id} (${message}): give it Workers Scripts: Edit on that account`,
        () => cloudflare(token, `accounts/${account_id}/workers/scripts/${name}/settings`).catch((error) => { if (error.status !== 404) throw error; }));
      if (instance.consentLog && !databaseId) await attempt((message) => `Cloudflare: the token cannot read D1 (${message}): give it D1: Edit`, () => findDatabase(token, account_id, databaseName(name)));
    }
    if (token && draft && files) {
      const out = mkdtempSync(join(tmpdir(), 'trackstack-'));
      try {
        const config = withDatabase(dir, (at) => build(loadInstance(at, { sameMeaning }), out))!;
        problems.push(...(await inspectRoutes(token, config, targets.fetch)).problems);
      } finally {
        rmSync(out, { recursive: true, force: true });
      }
    }
  }
  let accounts: Awaited<ReturnType<typeof chooseAccounts>> | undefined;
  const meta = command === 'plan' || (command === 'publish' && draft) ? await chooseMeta(brandsIn(dir), secret) : undefined;
  if (command === 'publish') problems.push(...meta?.problems ?? []);
  if (gtmKey) {
    if (command === 'publish' && draft) {
      accounts = await chooseAccounts(brandsIn(dir), { gtm: targets.gtm, analytics: targets.analytics! }, JSON.parse(gtmKey).client_email);
      problems.push(...accounts.problems);
    }
    let containers: Awaited<ReturnType<typeof containersOf>> | undefined;
    await attempt((message) => `Google: Tag Manager did not answer (${message}): switch on the Tag Manager API for the project of the key`, async () => { containers = await containersOf(targets.gtm); });
    for (const id of new Set(tracking.flatMap((one) => jobsOf(one).map(([, container]) => container)).filter((id) => id !== 'new'))) {
      if (containers && !containers.has(id)) problems.push(`${id} is not visible: in Tag Manager add ${JSON.parse(gtmKey).client_email} as a user with Publish`);
    }
  }
  return { problems, targets, accounts, meta };
}

/** Whether each host answers with the file of this directory. A static server has no header and no forget path. */
async function hostStates(loaded: Instance, get: typeof fetch) {
  const files = hostingOf(loaded.instance).type === 'files', served = servedFiles(loaded);
  return Promise.all(loaded.entries.map(async (entry) => {
    const response = await get(`https://${entry.host}${CONSENT_PATH}`).catch(() => null);
    const marked = files ? response?.ok : response?.headers.get('x-cookiestack') === entry.version;
    return { host: entry.host, matches: Boolean(marked) && (await response!.text()) === (files ? served.get(entry.host) : liveFile(entry)) };
  }));
}

const line = (name: string, matches: boolean) => console.log(`${name}: ${matches ? 'ok' : 'DIFFERENT'}`);

/**
 * Prints every host, container and measurement server; `ok` when all answer as published and the files have not moved on.
 * `seen`: what the wait after a publication saw. Asked again, a place of the network that still holds the old file could answer.
 */
async function report(dir: string, loaded: Instance, targets: ReturnType<typeof liveTargets>, seen?: Awaited<ReturnType<typeof hostStates>>) {
  const { published, draft, containers } = await status(dir, targets);
  if (published === undefined) { console.log('Nothing is published from this directory yet.'); return { ok: false, matches: false, containersMatch: false, draft, silent: [] }; }
  const hosts = seen ?? await hostStates(loaded, targets.fetch);
  for (const { host, matches } of hosts) line(host, matches);
  for (const { brand, kind, container, matches } of containers) line(`${brand} ${kind} ${container}`, matches);
  const silent: string[] = [];
  for (const server of serversOf(needs(dir, history(dir).findLast((one) => one.number === published)!.files).tracking as Brand[])) {
    const ok = await answers(server, targets.fetch);
    console.log(`${server}: ${ok ? 'ok' : 'NO ANSWER'}`);
    if (!ok) silent.push(server);
  }
  if (draft) console.log('The files changed since the last publication: run publish.');
  const matches = [...hosts, ...containers].every((one) => one.matches);
  return { ok: matches && !draft && !silent.length, matches, containersMatch: containers.every((one) => one.matches), draft, silent };
}

/** Publishes and returns the exit code: 0 all answers, 3 all is published and only what the client runs does not, 1 anything else. */
async function publication(dir: string) {
  const latest = values.resume ? history(dir).at(-1) : undefined;
  if (values.resume && !latest) throw new Error('Nothing to resume: this directory has no publication.');
  const { problems, targets, accounts, meta } = await preflight(dir, latest?.files);
  if (problems.length) throw new Error(`Nothing was published. To do:\n${problems.map((problem) => `- ${problem}`).join('\n')}`);
  // A resume publishes saved files, which already name everything.
  if (accounts) await makeMissing(dir, { gtm: targets.gtm, analytics: targets.analytics! }, { ...accounts, pixel: meta!.make }, console.log);
  const made = latest ? undefined : await ensureDatabase(dir, token);
  if (made) console.log(`consent log: database ${made}, named in instance.json`);
  const name = (step: Step) => (step.kind === 'banner' ? 'banner' : `${step.brand} ${step.kind} ${step.container}`);
  const done = await publish(dir, targets, { author: 'cli', sameMeaning, resume: latest?.number, onStep: (step) => { if (step.state !== 'unknown') console.log(`${name(step)}: ${step.state}`); } });
  const failed = done.steps.find((step) => step.state === 'failed');
  if (failed) throw new Error(`${name(failed)}: ${failed.error}\nFix it and run: npm run trackstack -- publish --resume --instance ${values.instance}`);

  let loaded: Instance;
  try {
    loaded = loadInstance(dir, { compare: false });
  } catch (error) {
    // Only a resume gets here: it publishes saved files, whatever the draft holds by now.
    console.log(`Published. The files have changed since and do not load:\n${(error as Error).message}`);
    return 1;
  }
  const { type } = hostingOf(loaded.instance), files = type === 'files';
  const own = type === 'server' && loaded.entries.length > 0;
  const published = loadFiles(dir, done.files);
  // A resume may find another draft: the hosts of a Worker are compared with what went out.
  if (!files) loaded = published.loaded;
  let seen: Awaited<ReturnType<typeof hostStates>> | undefined;
  if (files && loaded.entries.length) {
    // These files are the publication, and after --resume the draft may hold more than what was admitted.
    await admit(dir, contentOf(filesOf(dir)), { write: true });
    build(loaded);
    console.log('Upload each file to its host (Content-Type: text/javascript; charset=utf-8, Cache-Control: public, max-age=300):');
    for (const { host } of loaded.entries) console.log(`  ${join(dir, 'dist', 'hosts', host, CONSENT_PATH)} -> https://${host}${CONSENT_PATH}`);
  } else if (!own) {
    seen = await hostStates(loaded, targets.fetch);
    // Up to 60 s for the hosts to hand out the new file.
    const until = Date.now() + 60_000;
    while (Date.now() < until && !seen.every((one) => one.matches)) {
      await new Promise((next) => setTimeout(next, 3000));
      seen = await hostStates(loaded, targets.fetch);
    }
  }
  const { ok, matches, containersMatch, draft, silent } = await report(dir, loaded, targets, seen);
  const foreign = await foreignTags(published.brands, targets.gtm), second = await secondForwards(published.brands, targets.gtm);
  // Only a key that is in use: it sends from a server container, or it has just made the pixel.
  const pixels = await pixelNotes([...published.brands.values()].filter((one) => one.capi_token_entry && (one.server || meta?.made.has(one.meta_pixel_id))), secret);
  for (const note of pixels.unchecked) console.log(note);
  console.log('Left to do by hand:');
  // Until the new directory is started, the hosts cannot answer with it.
  if (own && !matches) for (const step of serverSteps(dir)) console.log(`- ${step}`);
  for (const note of pixels.left) console.log(`- ${note}`);
  if (loaded.entries.length) console.log(`- on every page, high in <head>: <script src="${CONSENT_PATH}"></script>`);
  if (loaded.gateways.length) console.log(`- the gateway for gtmPath: cd gtm-gateway && npm ci && npm run deploy -- --instance ${dir}`);
  console.log(`- commit ${dir} to your repository (without dist/)`);
  const configure = [...published.brands.values()].some((brand) => brand.server) ? `; the value of its CONTAINER_CONFIG: npm run --silent trackstack -- server-config --instance ${values.instance}` : '';
  for (const server of silent) console.log(`- the measurement server ${server} does not answer: Google Analytics events are lost until it runs${configure}`);
  for (const { web, name } of foreign) console.log(`- ${web}: the tag "${name}" sends to Google past your server: delete it in Tag Manager or add its name to retire.tag`);
  for (const { server, name } of second) console.log(`- ${server}: the tag "${name}" also forwards to Google Analytics, so events may be counted twice: pause or delete it in Tag Manager`);
  if (!matches && !own) console.log(files ? 'Upload the files, then run publish again to confirm.' : 'For a host marked DIFFERENT check that its DNS record is proxied, then run status.');
  if (ok) return 0;
  // The client's own server may be behind; everything TrackStack publishes may not.
  return (own ? containersMatch : matches) && !draft ? 3 : 1;
}

/** Prints only the values, for CONTAINER_CONFIG of the measurement servers; with --json also the addresses of each. */
async function serverConfig(dir: string) {
  const { tracking } = needs(dir);
  const ids = [...new Set(tracking.flatMap((one) => one.server ?? []))];
  if (!ids.length) throw new Error('No tracking entry of this instance has a server container.');
  if (ids.includes('new')) throw new Error('The server container is still "new": run publish first, which makes it.');
  const found = await serverConfigs(ids, liveTargets({ gtmKey: googleKey(), cloudflareToken: token, secret }).gtm);
  if (values.json) {
    const urls = (id: string) => [...new Set(serversOf(tracking.filter((one) => one.server === id)).map((url) => url.replace(/\/$/, '')))];
    console.log(JSON.stringify(found.map(({ id, config }) => ({ id, urls: urls(id), config })), null, 2));
  } else for (const { id, config } of found) console.log(found.length > 1 ? `${id} ${config}` : config);
}

async function main() {
  if (!['check', 'plan', 'publish', 'status', 'server-config'].includes(command ?? '') || !values.instance) throw new Error(USAGE);
  // npm runs scripts in the package directory; a path is meant from where the command was typed.
  const dir = resolve(process.env.INIT_CWD ?? '.', values.instance);
  if (command === 'check') {
    const { problems, warnings } = checkFiles(dir);
    for (const warning of warnings) console.warn(`warning: ${warning}`);
    if (problems.length) throw new Error(problems.join('\n'));
    console.log('ok');
  } else if (command === 'server-config') {
    await serverConfig(dir);
  } else if (command === 'publish') {
    process.exitCode = await publication(dir);
  } else {
    // Reading needs the same keys; a problem with the files is told by the command itself.
    const loaded = withDatabase(dir, (at) => loadInstance(at, { compare: false }));
    const { problems, targets, meta } = await preflight(dir, command === 'status' ? history(dir).at(-1)?.files : undefined, false);
    if (problems.length) throw new Error(problems.join('\n'));
    if (command === 'status') process.exitCode = (await report(dir, loaded, targets)).ok ? 0 : 1;
    else {
      const containers = await plan(dir, targets);
      for (const { brand, kind, container, changes } of containers) console.log([`== ${brand} ${kind} ${container}`, ...changes.length ? changes : ['no differences']].join('\n'));
      for (const line of [...meta?.lines ?? [], ...meta?.problems ?? []]) console.log(line);
      process.exitCode = containers.some((one) => one.changes.length) ? 2 : 0;
    }
  }
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
