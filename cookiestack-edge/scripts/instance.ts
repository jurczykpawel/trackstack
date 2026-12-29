// An instance is a directory with data only: instance.json and brands/*.json. This loads and checks it and writes what the Worker needs.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { buildSync } from 'esbuild';
import { getDomain } from 'tldts';
import { z } from 'zod';
import { trackingOf } from '../../gtm/lib.ts';
import { consentRevision, generatedText, KNOWN_TOOLS, resolveSite, requirePolicyHref, type SiteConsentConfig } from '../../packages/site-consent/src/config.ts';
import { CONSENT_PATH, withSettings, workerFile, type Entry } from '../src/compose.ts';
import { themeProblems } from '../src/theme.ts';
import { CONSENT_TEXT_REVISION } from '../../packages/site-consent/src/text.ts';

const KIT = resolve(import.meta.dirname, '..');
const LOG_LIMIT = { limit: 10, period: 60 } as const;

const host = z.string().regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, 'a host name in lowercase');
const servers = z.array(z.string()).optional();
const text = (about: string) => z.string().optional().describe(about);
const site = z.strictObject({
  hosts: z.array(host).min(1).describe('Host names with these settings, without https:// (e.g. shop.example.org), www included.'),
  gtmId: text('Web container id (GTM-…), shown in Tag Manager next to the container name. Required when the group has tools. "new": the container `trackstack publish` makes for the tracking entry of this domain.'),
  gtmPath: text('Cloudflare only: a directory you make up, e.g. /x1y2/, to serve GTM from your own domain (needs gtm-gateway).'),
  umami: z.strictObject({
    websiteId: z.string().describe('Website id shown in your Umami under the website settings.'),
    src: text('Address of the Umami script.js, when it differs from umamiSrc in instance.json.'),
    domains: text('Host names Umami counts, separated by commas; by default the current one.'),
  }).optional().describe('Cookieless Umami statistics; they run without consent.'),
  sourceBrand: text('Sent as source_brand with the consent events, for the server container to filter on: lowercase letters, digits or _.'),
  sgtmOrigins: servers.describe('Measurement server addresses of these hosts, when they differ from the group and instance.json.'),
  ownCookieBefore: z.boolean().optional().describe('true when these hosts kept the consent cookie for themselves before the group got cookie.domain.'),
});
const colour = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'a colour as #rrggbb').optional();
const theme = z.strictObject({
  accent: colour.describe('#rrggbb of the main buttons, switches and links, from the brand guide of the site.'),
  background: colour.describe('#rrggbb of the banner background.'),
  text: colour.describe('#rrggbb of the banner text.'),
  radius: z.number().int().min(0).max(32).optional().describe('Corner radius of the banner and its buttons in px.'),
})
  .superRefine((value, context) => { for (const message of themeProblems(value)) context.addIssue({ code: 'custom', message }); });
const consent = z.strictObject({
  theme: theme.describe('Colours of the banner.'),
  tools: z.array(z.enum(KNOWN_TOOLS, { error: `tools: only ${KNOWN_TOOLS.join(', ')}` })).describe('What the Tag Manager container really loads; the banner names exactly these.'),
  revision: z.number().describe('Start at 1. A higher number asks visitors again: raise it for a new host or a change in what they agree to; never lower it.'),
  cookie: z.strictObject({
    name: z.string().min(1).describe('Name of the consent cookie, also named in the privacy policy; one per group.'),
    days: z.number().describe('How long a decision is kept.'),
    domain: z.string().describe('Registrable domain (e.g. example.org) to share one decision with its subdomains.'),
    storageKey: z.string().describe('Key of the copy of the decision in the browser storage; a name you choose.'),
  }).partial().describe('The consent cookie.'),
  policyHref: z.string().describe('Address of the privacy policy, a full https:// one when the group has several hosts.'),
  lang: z.string().describe('Language of the banner; by default the lang of the page.'),
  translations: z.record(z.string(), z.any()).describe('Your own banner texts by language (consentModal, preferencesModal, as in vanilla-cookieconsent); without it the built-in English or Polish text.'),
  sgtmOrigins: z.array(z.string()).describe('Measurement server addresses of this group, when they differ from instance.json.'),
}).partial();
export const brandFile = z.strictObject({
  schemaVersion: z.literal(1).describe('Format of this file: 1.'),
  id: z.string().describe('Your short name for the brand.'),
  groups: z.array(z.strictObject({
    id: z.string().describe('Your short name for the group, unique in the brand.'),
    consent: consent.describe('Settings shared by the hosts of this group.'),
    sites: z.array(site).min(1).describe('The hosts of the group and what differs between them.'),
  })).describe('Consent groups: one group is one decision of a visitor; [] for a brand without a banner.'),
  // Checked by the schema of the tracking commands.
  tracking: z.array(z.unknown()).optional().describe('One entry per web container whose tags TrackStack makes; leave out containers you manage by hand.'),
});
const worker = z.string().regex(/^[a-z0-9-]+$/);
const accountId = z.string().regex(/^[0-9a-f]{32}$/);
const WORKER = 'Name you choose for the Worker: lowercase letters, digits, -.';
const ACCOUNT = 'Account ID from the Cloudflare dashboard.';
const databaseId = z.guid().optional();
const DATABASE = 'Id of the D1 database of the consent log; `trackstack publish` makes the database and writes this.';
/** Where the banner lives; another place is another variant. */
const hosting = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('cloudflare').describe('A Cloudflare Worker on your domain.'),
    worker: worker.describe(WORKER),
    account_id: accountId.describe(ACCOUNT),
    databaseId: databaseId.describe(DATABASE),
  }),
  z.strictObject({ type: z.literal('files').describe('Plain files you upload to any web server.') }),
  z.strictObject({ type: z.literal('server').describe('Your own server with Node.js or Docker, behind your web server.') }),
]);
export const instanceFile = z.strictObject({
  schemaVersion: z.literal(1).describe('Format of this file: 1.'),
  hosting: hosting.optional().describe('Where the banner lives.'),
  /** `worker`, `account_id` and `consentLog.databaseId` are the notation from before `hosting`. */
  worker: worker.optional().describe(`Older notation, instead of hosting. ${WORKER}`),
  account_id: accountId.optional().describe(`Older notation, instead of hosting. ${ACCOUNT}`),
  moduleVersion: z.string().regex(/^\d+\.\d+\.\d+(-[\w.]+)?$/).describe('Version of the consent module: a file name in cookiestack-edge/versions/ of TrackStack, normally the newest.'),
  sgtmOrigins: servers.describe('https:// addresses of your server-side Tag Manager for all hosts; [] when there is none.'),
  umamiSrc: text('Address of the script.js of your Umami.'),
  moduleOnlyHosts: z.array(host).optional().describe('Hosts that get the module alone and bring their settings in a block of the page.'),
  consentLog: z.strictObject({
    databaseId: databaseId.describe(`Older notation; with hosting write hosting.databaseId. ${DATABASE}`),
    days: z.number().int().positive().optional().describe('How long a logged decision is kept; by default the longest cookie.days.'),
    groups: z.array(z.string()).nonempty().optional().describe('<brand id>/<group id> to log; without it every group.'),
  }).optional().describe('Keeps every decision in your own database: D1 of your Cloudflare account, or a file on your server.'),
}).superRefine(({ hosting, worker, account_id, consentLog }, context) => {
  const problem = (field: string, message: string) => context.addIssue({ code: 'custom', path: field.split('.'), message });
  if (hosting) {
    if (worker !== undefined) problem('worker', 'remove it: hosting already says where the banner lives');
    if (account_id !== undefined) problem('account_id', 'remove it: hosting already says where the banner lives');
    if (consentLog?.databaseId !== undefined) problem('consentLog.databaseId', 'remove it; with Cloudflare write it as hosting.databaseId');
    else if (consentLog && hosting.type === 'cloudflare' && !hosting.databaseId) problem('hosting.databaseId', 'consentLog needs a database');
  } else if (worker === undefined && account_id === undefined) {
    problem('hosting', 'required: { "type": "cloudflare", "worker": …, "account_id": … }, { "type": "server" } or { "type": "files" }');
  } else {
    if (worker === undefined) problem('worker', 'required next to account_id');
    if (account_id === undefined) problem('account_id', 'required next to worker');
    if (consentLog && !consentLog.databaseId) problem('consentLog.databaseId', 'consentLog needs a database');
  }
});

/** Where the banner of an instance lives, whichever notation the file uses. */
export function hostingOf({ hosting: place, worker, account_id, consentLog }: z.infer<typeof instanceFile>): z.infer<typeof hosting> {
  const databaseId = consentLog?.databaseId;
  return place ?? { type: 'cloudflare', worker: worker!, account_id: account_id!, ...(databaseId && { databaseId }) };
}

/** For what only a Worker can do. */
export function workerOf(instance: z.infer<typeof instanceFile>) {
  const place = hostingOf(instance);
  if (place.type === 'files') throw new Error('hosting.type "files" has no Worker: run `build` in cookiestack-edge and upload dist/hosts/<host>/_c/consent.js to each host, or set hosting.type to "cloudflare".');
  if (place.type === 'server') throw new Error('hosting.type "server" has no Worker: run `deploy` in cookiestack-edge and start dist/server/ on your server.');
  return place;
}

/** Whether the choices of a group go to the log. */
const logs = ({ consentLog }: z.infer<typeof instanceFile>, name: string) => Boolean(consentLog) && (consentLog!.groups?.includes(name) ?? true);

/** Every publication so far, one entry per consent cookie, revision and list of hosts: a browser may hold a decision from any of them. */
const lockFile = z.array(z.strictObject({ cookie: z.string(), revision: z.number(), hosts: z.array(host), purposes: z.string().optional(), rehearsal: z.literal(true).optional() }));
const LOCK = 'consent-lock.json';
const readLock = (dir: string) => (existsSync(join(dir, LOCK)) ? read(join(dir, LOCK), lockFile) : []);

export interface Instance {
  dir: string;
  instance: z.infer<typeof instanceFile>;
  entries: Entry[];
  asked: z.infer<typeof lockFile>;
  groups: { brand: string; group: string; hosts: string[] }[];
  /** One per zone and path the sites load GTM from. */
  gateways: { zone: string; path: `/${string}/`; origin: `${string}.fps.goog` }[];
  warnings: string[];
}

function read<T>(path: string, schema: z.ZodType<T>): T {
  const parsed = schema.safeParse(JSON.parse(readFileSync(path, 'utf8')));
  if (!parsed.success) throw new Error(`${path}:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

/** Fingerprint of the texts that say what a visitor agrees to. */
function purposesOf({ translations }: SiteConsentConfig) {
  const texts = translations
    ? Object.fromEntries(Object.entries(translations).map(([lang, { consentModal, preferencesModal }]) => [lang, [consentModal.description, preferencesModal.sections]]))
    : `built-in ${CONSENT_TEXT_REVISION}`;
  return sha256(texts);
}

/** The same content gives the same hash, whatever the order of its keys. */
const stable = (value: unknown) => JSON.stringify(value, (_, one) => (one && typeof one === 'object' && !Array.isArray(one) ? Object.fromEntries(Object.entries(one).sort()) : one));
const sha256 = (value: unknown) => createHash('sha256').update(stable(value)).digest('hex');

/** The built-in text is the one of this code; a released module shows it only when it was built with the same revision. */
function requireSameText(version: string) {
  const released = (JSON.parse(readFileSync(join(KIT, 'versions', 'text-revisions.json'), 'utf8')) as Record<string, number>)[version];
  if (released !== CONSENT_TEXT_REVISION) throw new Error(`moduleVersion ${version} shows the built-in text of revision ${released ?? 'unknown'}, this code has ${CONSENT_TEXT_REVISION}: raise moduleVersion`);
}

/** The banner text of each language a host can show, with its hash. */
function bannerVariants({ entries }: Instance, host: string) {
  const entry = entries.find((found) => found.host === host);
  if (!entry?.settings) return [];
  const site = resolveSite(entry.settings as SiteConsentConfig);
  if (!site.tools.length) return [];
  if (!site.translations) requireSameText(entry.version);
  const texts = site.translations ?? { pl: generatedText(site, 'pl'), en: generatedText(site, 'en') };
  return Object.entries(texts).map(([lang, text]) => {
    const content = { version: entry.version, lang, tools: site.tools, text };
    return { lang, hash: sha256(content), content };
  });
}

const hashesOf = (variants: ReturnType<typeof bannerVariants>) => Object.fromEntries(variants.map(({ lang, hash }) => [lang, hash]));
/** Language to hash of the archived text, for the banner file of `host`. */
export const textHashes = (loaded: Instance, host: string): Record<string, string> => hashesOf(bannerVariants(loaded, host));

const TEXTS = 'consent-texts.json';
const position = z.strictObject({ time: z.string(), brand: z.string(), group: z.string(), hosts: z.array(host), texts: z.record(z.string(), z.string()) });
const textsFile = z.strictObject({ texts: z.record(z.string(), z.unknown()), publications: z.array(position) });

export const readTexts = (dir: string) => (existsSync(join(dir, TEXTS)) ? read(join(dir, TEXTS), textsFile) : { texts: {}, publications: [] });

/** Gives each banner host what the Worker needs to take its decisions: the texts of this publication and of every earlier one. */
function addLog(loaded: Instance, days: number) {
  const { publications } = readTexts(loaded.dir);
  for (const entry of loaded.entries) {
    const group = loaded.groups.find(({ hosts }) => hosts.includes(entry.host));
    if (!group || !logs(loaded.instance, `${group.brand}/${group.group}`)) continue;
    const variants = textHashes(loaded, entry.host);
    if (!Object.keys(variants).length) continue;
    const now = { ...group, texts: variants };
    const shown = [...publications.filter(({ hosts }) => hosts.includes(entry.host)), now];
    // A text shown under two groups counts for the later one.
    const accepted = Object.fromEntries(shown.flatMap(({ brand, group, texts }) => Object.values(texts).map((hash) => [hash, `${brand}/${group}`])));
    entry.log = { days, variants, accepted };
  }
}

/** Keeps every text a publication shows, and who it was shown to from when. Nothing is ever dropped. */
function archiveTexts(loaded: Instance) {
  const path = join(loaded.dir, TEXTS);
  const archive = readTexts(loaded.dir);
  const latest = new Map(archive.publications.flatMap((one) => one.hosts.map((name) => [name, one] as const)));
  const same = (one?: z.infer<typeof position>) => one && stable([one.brand, one.group, one.hosts, one.texts]);
  const now = new Map<string, z.infer<typeof position>>();
  const time = new Date().toISOString();
  for (const { brand, group, hosts } of loaded.groups) {
    for (const name of [...hosts].sort()) {
      const variants = bannerVariants(loaded, name);
      if (!variants.length) continue;
      for (const { hash, content } of variants) archive.texts[hash] ??= content;
      const texts = hashesOf(variants);
      const key = stable([brand, group, texts]);
      const found = now.get(key) ?? { time, brand, group, hosts: [], texts };
      found.hosts.push(name);
      now.set(key, found);
    }
  }
  const added = [...now.values()].filter((one) => one.hosts.some((name) => same(latest.get(name)) !== same(one)));
  if (!added.length) return;
  archive.publications.push(...added);
  // Replaced whole: a half written file would lose the history.
  writeFileSync(`${path}.tmp`, `${JSON.stringify(archive, null, 2)}\n`);
  renameSync(`${path}.tmp`, path);
}

const RELATIVE_LINK = /(?:href|src)\s*=(?!\s*(?:\\?["'])?(?:https?:|mailto:|tel:|#|\/\/))/i;

/**
 * Loads the instance; throws with every problem at once. `compare: false` skips the record of who was asked; `sameMeaning`
 * takes changed purpose texts under a published revision, for a fix such as a typo.
 */
export function loadInstance(dir: string, { compare = true, sameMeaning = false, moduleOf = moduleFile } = {}): Instance {
  const instance = read(join(dir, 'instance.json'), instanceFile);
  const version = instance.moduleVersion;
  const brands = readdirSync(join(dir, 'brands')).filter((name) => name.endsWith('.json')).sort().map((file) => ({ file, ...read(join(dir, 'brands', file), brandFile) }));
  const tracking = trackingOf(brands);
  const problems = tracking.problems;
  for (const { file, groups, tracking: own } of brands) if (!groups.length && !own?.length) problems.push(`${file}: neither groups nor tracking`);
  const entries: Entry[] = [];
  const hosts = new Set<string>();
  const names = new Set<string>();
  const banners = new Set<string>();
  const groups: Instance['groups'] = [];
  const cookies = new Map<string, string>();
  const lock = compare ? readLock(dir) : [];
  const asked: Instance['asked'] = [];
  const zoneOf = (name: string) => getDomain(name) ?? name;
  const add = (entry: Omit<Entry, 'zone' | 'version'>) => {
    if (hosts.has(entry.host)) problems.push(`${entry.host}: listed twice; a host belongs to one group`);
    hosts.add(entry.host);
    entries.push({ zone: zoneOf(entry.host), version, ...entry });
  };
  const { consentLog } = instance;
  const { type } = hostingOf(instance);
  if (type === 'files' && consentLog) problems.push('consentLog: needs a Worker; remove it (hosting.type is "files")');
  /** The longest a banner of this instance keeps a consent: the proof has to live as long. */
  let longest = 0;
  if (!existsSync(join(KIT, 'versions', `${version}.txt`))) problems.push(`moduleVersion: ${version} is not in versions/`);
  // The file of the version says what it knows, so there is no second list to keep.
  else if (consentLog && !moduleOf(version).includes('logPath')) problems.push(`consentLog: moduleVersion ${version} has no consent log (logPath); raise moduleVersion to a version that has it`);

  for (const brand of brands) {
    for (const group of brand.groups) {
      const name = `${brand.id}/${group.id}`;
      const members = group.sites.flatMap((entry) => entry.hosts);
      const shared = group.consent;
      if (names.has(name)) problems.push(`${name}: the group id is used twice`);
      names.add(name);
      groups.push({ brand: brand.id, group: group.id, hosts: members });
      const domain = shared.cookie?.domain;
      const outside = domain ? members.filter((one) => one !== domain && !one.endsWith(`.${domain}`)) : [];
      if (new Set(members.map(zoneOf)).size > 1) problems.push(`${name}: several registrable domains; a group has one`);
      for (const one of outside) problems.push(`${name}: ${one} is outside cookie.domain ${domain}`);
      if (!domain && new Set(members.map((one) => one.replace(/^www\./, ''))).size > 1) problems.push(`${name}: cookie.domain: several hosts need one to share the decision`);
      const relativeLink = (shared.policyHref !== undefined && !/^https?:\/\//.test(shared.policyHref)) || RELATIVE_LINK.test(JSON.stringify(shared.translations ?? {}));
      if (members.length > 1 && relativeLink) problems.push(`${name}: a relative link; with several hosts write full https:// addresses`);
      for (const { hosts: own, umami, ownCookieBefore, ...difference } of group.sites) {
        if (ownCookieBefore && !domain) problems.push(`${name}: ownCookieBefore: needs cookie.domain`);
        const sgtmOrigins = difference.sgtmOrigins ?? shared.sgtmOrigins ?? instance.sgtmOrigins;
        const src = umami?.src ?? instance.umamiSrc;
        const settings = { ...shared, ...difference, ...(sgtmOrigins && { sgtmOrigins }), ...(umami && { umami: { ...umami, ...(src && { src }) } }) } as SiteConsentConfig;
        let revision: number | undefined;
        try {
          const resolved = resolveSite(settings);
          if (resolved.tools.length) banners.add(name);
          requirePolicyHref(resolved, logs(instance, name));
          if (settings.tools?.length && !resolved.gtmId) problems.push(`${name} (${own[0]}): gtmId: tools are on, name the container`);
          if (resolved.tools.length) {
            revision = consentRevision(resolved);
            longest = Math.max(longest, resolved.cookie.days);
          }
        } catch (error) {
          problems.push(`${name} (${own[0]}): ${(error as Error).message}`);
        }
        for (const one of own) {
          const key = `cookie ${settings.cookie?.name ?? 'cc_cookie'} under ${zoneOf(one)}`;
          if ((cookies.get(key) ?? name) !== name) problems.push(`${key}: used by ${cookies.get(key)} and ${name}; each group needs its own name`);
          cookies.set(key, name);
          if (revision !== undefined) {
            const current = asked.find(({ cookie }) => cookie === key);
            if (current) current.hosts.push(one);
            else asked.push({ cookie: key, revision, hosts: [one], purposes: purposesOf(settings) });
          }
          add({ host: one, settings, hosts: members, ...(ownCookieBefore && { ownCookieBefore }) });
        }
      }
    }
  }
  // The module carries a decision over to a renamed cookie, so a shared host counts like the same cookie.
  for (const { cookie, revision, purposes, hosts: members } of asked) {
    const earlier = lock.filter((entry) => entry.revision === revision && (entry.cookie === cookie || entry.hosts.some((one) => members.includes(one))));
    // Records from before the fingerprint say nothing about the texts.
    const published = earlier.flatMap((entry) => entry.purposes ?? []);
    if (!sameMeaning && published.length && !published.includes(purposes!)) problems.push(`${cookies.get(cookie)}: the texts of the consent purposes changed; raise revision so visitors are asked again (a fix that keeps their meaning: --same-meaning)`);
    for (const one of members) {
      if (earlier.some((entry) => !entry.hosts.includes(one))) problems.push(`${cookies.get(cookie)}: ${one} is new in this group; raise revision to one never used before so visitors are asked again`);
    }
  }
  for (const one of instance.moduleOnlyHosts ?? []) add({ host: one });

  // Google serves the container named by ?id=, so the zone's own host decides the origin when it loads GTM from elsewhere.
  const paths = new Map<string, { zone: string; path: `/${string}/`; ids: Set<string> }>();
  for (const { host: one, zone, settings } of entries) {
    const { gtmPath, gtmId } = (settings ?? {}) as SiteConsentConfig;
    if (!gtmPath) continue;
    if (type !== 'cloudflare') { problems.push(`${one}: gtmPath: needs a Worker; remove it (hosting.type is "${type}")`); continue; }
    if (!gtmId) { problems.push(`${one}: gtmPath: needs gtmId`); continue; }
    const key = `${zone}${gtmPath}`;
    const found = paths.get(key) ?? { zone, path: gtmPath as `/${string}/`, ids: new Set<string>() };
    paths.set(key, found);
    found.ids.add(gtmId);
  }
  const gateways = [...paths].map(([key, { zone, path, ids }]) => {
    if (ids.size > 1) problems.push(`${key}: ${[...ids].join(' and ')} on one gateway path`);
    const apex = entries.find((found) => found.host === zone)?.settings as SiteConsentConfig | undefined;
    const id = (!apex?.gtmPath && apex?.gtmId) || [...ids][0]!;
    return { zone, path, origin: `${id.toLowerCase() as Lowercase<string>}.fps.goog` as const };
  });
  const tracked = new Set([...tracking.brands.values()].map((brand) => brand.web));
  const warnings = [...new Set(entries.flatMap(({ settings }) => (settings as SiteConsentConfig | undefined)?.gtmId ?? []))]
    .filter((id) => !tracked.has(id) && id !== 'GTM-NEW').map((id) => `${id}: no entry in tracking, \`npm run gtm\` leaves this container alone`);
  if (consentLog && !longest) problems.push('consentLog: no host shows a banner');
  for (const name of consentLog?.groups ?? []) {
    if (!names.has(name)) problems.push(`consentLog.groups: ${name} is not a group of this instance`);
    else if (!banners.has(name)) problems.push(`consentLog.groups: ${name} shows no banner`);
  }
  if (consentLog?.days && consentLog.days < longest) problems.push(`consentLog.days: ${consentLog.days} is shorter than cookie.days ${longest}; a proof has to live as long as the consent`);
  if (problems.length) throw new Error([...new Set(problems)].join('\n'));
  const loaded = { dir: resolve(dir), instance, entries, asked, groups, gateways, warnings };
  if (consentLog) addLog(loaded, consentLog.days ?? longest);
  return loaded;
}

export const moduleFile = (version: string) => readFileSync(join(KIT, 'versions', `${version}.txt`), 'utf8');

/** Site copies for build, sync and status. A returning Node server answers the same paths as before the outage. */
export function servedFiles({ instance, entries }: Instance) {
  const server = hostingOf(instance).type === 'server';
  return new Map(entries.map((entry) => {
    const code = moduleFile(entry.version);
    return [entry.host, server ? workerFile(code, entry) : withSettings(code, entry.settings, entry.hosts, entry.ownCookieBefore)];
  }));
}

/** For your own server: the Worker's code with the entries and module versions in one file, and how to run it in Docker. */
function writeServer({ dir, entries }: Instance) {
  const out = join(dir, 'dist', 'server');
  mkdirSync(out, { recursive: true });
  buildSync({
    stdin: { resolveDir: KIT, contents: [
      `import { run } from './server/server.ts';`,
      `import { FILES } from './src/versions.ts';`,
      `run({ entries: ${JSON.stringify(entries)}, files: FILES }, ${JSON.stringify(LOG_LIMIT)});`,
    ].join('\n') },
    bundle: true, platform: 'node', format: 'esm', target: 'node26', loader: { '.txt': 'text' }, outfile: join(out, 'server.mjs'), logLevel: 'silent',
  });
  writeFileSync(join(out, 'compose.yaml'), COMPOSE);
}

const COMPOSE = `# Written by TrackStack. After a new server.mjs or compose.yaml: docker compose up -d --force-recreate
name: trackstack-consent
services:
  consent:
    image: node:26-alpine
    user: node
    working_dir: /app
    command: ["node", "server.mjs"]
    environment:
      HOST: 0.0.0.0
      PORT: "8080"
      CONSENT_DB: /home/node/consent.db
      # The header with the visitor's address, when another proxy stands before yours (e.g. cf-connecting-ip).
      CLIENT_IP_HEADER: \${CLIENT_IP_HEADER:-}
    ports:
      - "127.0.0.1:\${PORT:-8790}:8080"
    volumes:
      - ./server.mjs:/app/server.mjs:ro
      - consent-data:/home/node
    restart: unless-stopped
    mem_limit: 128m
    healthcheck:
      test: ["CMD", "wget", "-qO-", "http://127.0.0.1:8080/healthz"]
      interval: 5s
      timeout: 3s
volumes:
  consent-data:
`;

/** What to do with `dist/server/` of the instance in `dir`. */
export const serverSteps = (dir: string) => [
  `copy server.mjs and compose.yaml (only these two) from ${join(dir, 'dist', 'server')} to your server`,
  'there, in that directory: docker compose up -d --force-recreate',
  'have your web server pass /_c/* of every host to 127.0.0.1:8790 (docs/client-setup.md, path C)',
  'then run status',
];

/** Writes the ready files into `out`; with Cloudflare also the Worker and its wrangler config, and returns the config. */
/** `contentOnly` leaves the routes out: wrangler then keeps the live ones, and a key without access to routes is enough. */
export function build(loaded: Instance, out = join(loaded.dir, 'dist'), { contentOnly = false } = {}) {
  const { instance, entries } = loaded;
  rmSync(join(out, 'hosts'), { recursive: true, force: true });
  for (const [name, file] of servedFiles(loaded)) {
    mkdirSync(join(out, 'hosts', name, '_c'), { recursive: true });
    writeFileSync(join(out, 'hosts', name, CONSENT_PATH), file);
  }
  const place = hostingOf(instance);
  if (place.type !== 'cloudflare') return;
  const databaseId = instance.consentLog && place.databaseId;
  const log = databaseId ? {
    d1_databases: [{ binding: 'CONSENT_LOG', database_id: databaseId }],
    // Bindings with one namespace share their counters across the account, so each log gets its own.
    ratelimits: [{ name: 'CONSENT_LIMIT', namespace_id: String(parseInt(databaseId.slice(0, 7), 16) + 1), simple: LOG_LIMIT }],
  } : undefined;
  // The bundler resolves the import from the real place of the file.
  const source = relative(realpathSync(out), realpathSync(join(KIT, 'src')));
  writeFileSync(join(out, 'worker.ts'), [
    `import { createHandler } from '${source}/handler.ts';`,
    `import { FILES } from '${source}/versions.ts';`,
    `export default createHandler({ entries: ${JSON.stringify(entries)}, files: FILES });`,
    '',
  ].join('\n'));
  const wrangler = {
    name: place.worker,
    main: 'worker.ts',
    compatibility_date: '2026-11-20',
    account_id: place.account_id,
    workers_dev: false,
    preview_urls: false,
    logpush: false,
    observability: { enabled: false },
    routes: entries.map(({ host: name, zone }) => ({ pattern: `${name}${CONSENT_PATH.slice(0, CONSENT_PATH.lastIndexOf('/') + 1)}*`, zone_name: zone })),
    ...log,
  };
  writeFileSync(join(out, 'wrangler.jsonc'), `${JSON.stringify({ ...wrangler, routes: contentOnly ? undefined : wrangler.routes }, null, 2)}\n`);
  return wrangler;
}

export type WorkerConfig = NonNullable<ReturnType<typeof build>>;

/**
 * Builds, records who is asked and what they are shown, then publishes: a publication that fails halfway may already be live.
 * `archive: false` is for a rehearsal, whose texts nobody sees
 * and whose new entries of the lock are marked: they prove no publication.
 * For your own server `dist/server/` is the publication, so a rehearsal writes none and `publish` is not asked.
 */
export async function deploy(loaded: Instance, publish: (config: WorkerConfig) => Promise<void>, { archive = true, ...options }: { contentOnly?: boolean; archive?: boolean } = {}) {
  const own = hostingOf(loaded.instance).type === 'server';
  if (!own) workerOf(loaded.instance);
  const config = build(loaded, undefined, options);
  if (archive) archiveTexts(loaded);
  // Nothing is ever dropped: a removed host keeps the decisions it was given.
  const key = ({ cookie, revision, hosts }: Instance['asked'][number]) => JSON.stringify([cookie, revision, hosts]);
  const now = new Set(loaded.asked.map(key));
  // A record without a fingerprint gives way to the same publication with one.
  const lock = readLock(loaded.dir), before = lock.filter((entry) => entry.purposes || !now.has(key(entry)));
  const released = (one: Instance['asked'][number]) => lock.some((entry) => !entry.rehearsal && key(entry) === key(one) && (!entry.purposes || entry.purposes === one.purposes));
  const asked = archive ? loaded.asked : loaded.asked.map((one) => (released(one) ? one : { ...one, rehearsal: true as const }));
  const record = new Map([...before, ...asked].map((entry) => [`${key(entry)}${entry.purposes}`, entry]));
  writeFileSync(join(loaded.dir, LOCK), `${JSON.stringify([...record.values()], null, 2)}\n`);
  if (!own) await publish(config!);
  else if (archive) writeServer(loaded);
}
