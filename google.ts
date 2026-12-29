// The fields of a brand file that say "new", and what publication makes for them in Google: containers and the property of Analytics.
import { readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { containersOf, list, type Api } from './gtm/lib.ts';

type Files = Record<string, string>;
const NEW = 'new';
const FIELDS = ['web', 'server', 'ga4_measurement_id', 'meta_pixel_id'] as const;

export const brandsIn = (dir: string): Files => Object.fromEntries(readdirSync(join(dir, 'brands')).filter((name) => name.endsWith('.json'))
  .map((name) => [`brands/${name}`, readFileSync(join(dir, 'brands', name), 'utf8')]));
// A file that does not parse is left to `check`.
const parsed = (files: Files) => Object.entries(files).filter(([name]) => name.startsWith('brands/')).map(([name, text]) => {
  let data: any;
  try { data = JSON.parse(text); } catch { data = {}; }
  return { name, data };
});
/** The tracking entry whose domain covers a host, the longest one first. */
const covering = (tracking: any[] = [], host = '') => tracking.filter((one) => host === one.domain || host.endsWith(`.${one.domain}`)).sort((a, b) => b.domain.length - a.domain.length)[0];

/** Every field that still says "new", the tracking entries of a file before its sites. */
export const unfilled = (files: Files) => parsed(files).flatMap(({ name, data }) => [
  ...(data.tracking ?? []).flatMap((entry: any, i: number) => FIELDS.filter((field) => entry?.[field] === NEW).map((field) => ({ name, field: field as string, path: ['tracking', i], entry }))),
  ...(data.groups ?? []).flatMap((group: any, g: number) => (group?.sites ?? []).flatMap((site: any, s: number) => (site?.gtmId === NEW
    ? [{ name, field: 'gtmId', path: ['groups', g, 'sites', s], entry: covering(data.tracking, site.hosts?.[0]) }] : []))),
]);

/** The files with a stand-in for the containers that sites still wait for, so they load before `publish` makes them. */
export function standInNew(files: Files): Files {
  const out = { ...files };
  for (const { name, data } of parsed(files)) {
    const sites = (data.groups ?? []).flatMap((group: any) => group?.sites ?? []).filter((site: any) => site?.gtmId === NEW);
    for (const site of sites) {
      const web = covering(data.tracking, site.hosts?.[0])?.web;
      site.gtmId = web && web !== NEW ? web : 'GTM-NEW';
    }
    if (sites.length) out[name] = JSON.stringify(data);
  }
  return out;
}

/** The exact name is how a later run finds what an earlier one made. */
export const nameOf = (entry: { domain: string }, field: string) => `TrackStack ${entry.domain}${field === 'web' || field === 'server' ? ` ${field}` : ''}`;

/** A "new" that `publish` could not fill the way the file means it. */
export function newProblems(files: Files) {
  const fields = unfilled(files);
  // A property and a pixel may share a name, so the field counts too.
  const names = fields.filter((one) => one.field !== 'gtmId').map((one) => `${one.field}/${nameOf(one.entry, one.field)}`);
  return [
    ...[...new Set(names.filter((name, i) => names.indexOf(name) !== i))].map((name) => `two tracking entries ask for a new "${name.slice(name.indexOf('/') + 1)}": give them different domains, or write the id in one`),
    ...fields.filter((one) => one.field === 'meta_pixel_id' && !one.entry.capi_token_entry).map((one) => `${one.name}: meta_pixel_id "new" needs capi_token_entry, the entry with the Meta key`),
    ...fields.filter((one) => one.field === 'gtmId' && !one.entry).map((one) => `${one.name}: gtmId "new": no tracking entry of this file covers the host`),
  ];
}

/** The Google accounts to make things in, or what to do to have one; reads only. */
export async function chooseAccounts(files: Files, { gtm, analytics }: { gtm: Api; analytics: Api }, email: string, env = process.env) {
  const fields = unfilled(files), problems: string[] = [];
  async function choose(product: string, variable: string, find: () => Promise<[string, string][]>, todo: string) {
    let found: [string, string][];
    try { found = await find(); } catch (error) { problems.push(`Google: ${product} did not answer (${(error as Error).message}): ${todo}`); return; }
    const picked = env[variable] ?? (found.length === 1 ? found[0]![0] : undefined);
    if (found.some(([id]) => id === picked)) return picked;
    problems.push(found.length ? `Google: set ${variable} to one of the ${product} accounts: ${found.map(([id, name]) => `${name} (${id})`).join(', ')}`
      : `Google: the service account sees no ${product} account: ${todo}`);
  }
  return {
    problems,
    gtm: fields.some((one) => one.field === 'web' || one.field === 'server') ? await choose('Tag Manager', 'GTM_ACCOUNT_ID',
      async () => ((await gtm('GET', 'accounts')).account ?? []).map((one: any) => [one.accountId, one.name]),
      `add ${email} as an administrator of the Tag Manager account`) : undefined,
    ga: fields.some((one) => one.field === 'ga4_measurement_id') ? await choose('Analytics', 'GA_ACCOUNT_ID',
      async () => (await list(analytics, 'accounts', 'accounts')).map((one) => [one.name.split('/')[1], one.displayName]),
      `add ${email} as an Editor of the Analytics account and switch on the Google Analytics Admin API for the project of the key`) : undefined,
  };
}

async function container(api: Api, account: string, name: string, usage: string, say: (line: string) => void) {
  const path = `accounts/${account}/containers`;
  const found = (await list(api, path, 'container')).find((one) => one.name === name) ?? await api('POST', path, { name, usageContext: [usage] });
  say(`Tag Manager: ${found.publicId} is "${name}"`);
  return found.publicId as string;
}

async function measurementId(api: Api, account: string, domain: string, say: (line: string) => void) {
  const name = nameOf({ domain }, 'ga4_measurement_id');
  let property = (await list(api, `properties?filter=parent:accounts/${account}`, 'properties')).find((one) => one.displayName === name);
  if (!property) {
    const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
    property = await api('POST', 'properties', { parent: `accounts/${account}`, displayName: name, timeZone });
    say(`Analytics: property "${name}" made with the time zone ${timeZone}, the one of this computer; change it in Analytics > Admin > Property details`);
  }
  const streams = `${property!.name}/dataStreams`;
  const stream = (await list(api, streams, 'dataStreams')).find((one) => one.type === 'WEB_DATA_STREAM')
    ?? await api('POST', streams, { type: 'WEB_DATA_STREAM', displayName: domain, webStreamData: { defaultUri: `https://${domain}` } });
  return stream.webStreamData.measurementId as string;
}

/** Writes `id` over the "new" at `path`; every other character of the file stays. */
function put(file: string, path: (string | number)[], field: string, id: string) {
  const text = readFileSync(file, 'utf8'), want = JSON.parse(text);
  path.reduce((at, key) => at[key], want)[field] = id;
  // The occurrence that gives exactly the wanted data is the one at `path`.
  for (const { index, 0: found } of text.matchAll(new RegExp(`"${field}"\\s*:\\s*"${NEW}"`, 'g'))) {
    const changed = `${text.slice(0, index)}${found.slice(0, -`"${NEW}"`.length)}"${id}"${text.slice(index + found.length)}`;
    if (!isDeepStrictEqual(JSON.parse(changed), want)) continue;
    writeFileSync(`${file}.tmp`, changed);
    renameSync(`${file}.tmp`, file);
    return;
  }
  throw new Error(`${file}: write ${id} as ${path.join('.')}.${field}`);
}

/** Makes what the brand files ask for, or finds it by name, and writes each id down at once. */
export async function makeMissing(dir: string, { gtm, analytics }: { gtm: Api; analytics: Api }, accounts: { gtm?: string; ga?: string; pixel?: (entry: any, say: (line: string) => void) => Promise<string> }, say: (line: string) => void) {
  for (const { name, field, path, entry } of unfilled(brandsIn(dir))) {
    const id = field === 'gtmId' ? entry.web
      : field === 'meta_pixel_id' ? await accounts.pixel!(entry, say)
      : field === 'ga4_measurement_id' ? await measurementId(analytics, accounts.ga!, entry.domain, say)
        : await container(gtm, accounts.gtm!, nameOf(entry, field), field, say);
    put(join(dir, name), path, field, id);
    // The sites of this entry come later and take its web container.
    if (field !== 'gtmId') entry[field] = id;
  }
}

/** What CONTAINER_CONFIG of each server takes. It opens the configuration of the container, so only `server-config` prints it. */
export async function serverConfigs(ids: string[], gtm: Api) {
  const containers = await containersOf(gtm);
  return Promise.all(ids.map(async (id) => {
    const found = containers.get(id);
    if (!found) throw new Error(`${id} is not visible to the service account`);
    return { id, config: (await gtm('GET', `${found.path}:snippet`)).containerConfig as string };
  }));
}
