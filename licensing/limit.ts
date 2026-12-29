// The one place that decides whether a publication fits: free is one consent group and one registrable domain over all
// directories of a computer, a license covers as many domains as its tier says. What was published stays publishable.
import { existsSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { getDomain } from 'tldts';
import { license, locked, type Terms } from './gate.ts';
import type { Fetch } from './jwks.ts';
import { BUY_URL } from './seller.ts';

export { license, type Terms } from './gate.ts';
export { BUY_URL } from './seller.ts';

/** What one publication puts out. */
export type Content = { groups: { name: string; hosts: string[] }[]; hosts: string[] };
export type LicenseOptions = { token?: string; dir?: string; fetch?: Fetch; now?: () => number };
type Names = { groups: string[]; domains: string[] };
/** The place a directory occupies and, in `proven`, all it ever published: that only grows. */
type Entry = Names & { proven: Names };

const domainOf = (host: string) => getDomain(host, { allowPrivateDomains: true }) ?? host;
const unique = (list: string[]) => [...new Set(list)];
/** `.invalid` (RFC 2606) cannot be registered, so it is no domain. */
const domainsOf = (hosts: string[]) => unique(hosts.filter((host) => !host.endsWith('.invalid')).map(domainOf));
const namesOf = ({ groups, hosts }: Content): Names => ({ groups: unique(groups.map((group) => group.name)), domains: domainsOf(hosts) });
const merge = (a: Names, b: Names): Names => ({ groups: unique([...a.groups, ...b.groups]), domains: unique([...a.domains, ...b.domains]) });
const NONE: Names = { groups: [], domains: [] };

/** The files of a draft, as a publication keeps them. `instance` false: a directory of GTM containers alone may lack instance.json. */
export const filesOf = (dir: string, instance = true): Record<string, string> => Object.fromEntries([...(instance || existsSync(join(dir, 'instance.json')) ? ['instance.json'] : []),
  ...readdirSync(join(dir, 'brands')).filter((name) => name.endsWith('.json')).sort().map((name) => `brands/${name}`)].map((name) => [name, readFileSync(join(dir, name), 'utf8')]));

export function contentOf(files: Record<string, string>): Content {
  const brands = Object.entries(files).filter(([name]) => name.startsWith('brands/')).map(([, text]) => JSON.parse(text));
  const groups = brands.flatMap((brand) => (brand.groups ?? []).map((group: { id: string; sites: { hosts: string[] }[] }) => {
    const hosts = group.sites.flatMap((site) => site.hosts);
    return { name: `${hosts.map(domainOf).sort()[0]}/${brand.id}/${group.id}`, hosts };
  }));
  const tracked: string[] = brands.flatMap((brand) => (brand.tracking ?? []).map((entry: { domain: string }) => entry.domain));
  return { groups, hosts: [...groups.flatMap((group: Content['groups'][number]) => group.hosts), ...(JSON.parse(files['instance.json'] ?? '{}').moduleOnlyHosts ?? []), ...tracked] };
}

const parsed = <T>(path: string, empty: T): T => { try { return JSON.parse(readFileSync(path, 'utf8')) ?? empty; } catch { return empty; } };

const isNames = (value?: Names) => Array.isArray(value?.groups) && Array.isArray(value?.domains);

/** `published.json`: what each directory of this computer has published. What is broken in it counts as empty. */
function readRecord(path: string): Record<string, Entry> {
  const record = parsed<Record<string, Entry>>(path, {});
  return Object.fromEntries(Object.entries(record).filter(([, entry]) => isNames(entry))
    .map(([dir, entry]) => [dir, { ...entry, proven: merge(entry, isNames(entry.proven) ? entry.proven : NONE) }]));
}

/** What the directory itself shows as published: its consent lock without rehearsals and its finished live publications. */
function proofOf(dir: string, content: Content): Names {
  const lock = parsed<{ hosts?: string[]; rehearsal?: boolean }[]>(join(dir, 'consent-lock.json'), []);
  const locked = new Set((Array.isArray(lock) ? lock : []).flatMap((entry) => (!entry.rehearsal && entry.hosts) || []));
  const folder = join(dir, 'publications');
  return (existsSync(folder) ? readdirSync(folder) : []).filter((name) => /^\d+\.json$/.test(name)).flatMap((name) => {
    // A damaged file proves nothing.
    try {
      const one = JSON.parse(readFileSync(join(folder, name), 'utf8'));
      return one.live && one.steps.every((step: { state: string }) => step.state === 'done') ? [namesOf(contentOf(one.files))] : [];
    } catch {
      return [];
    }
  }).reduce(merge, { groups: content.groups.filter((group) => group.hosts.some((host) => locked.has(host))).map((group) => group.name), domains: domainsOf([...locked]) });
}

/** What the directory `dir` still has in its draft of what its record lists. */
function held(dir: string, record?: Names): Names {
  if (!record || !existsSync(join(dir, 'brands'))) return NONE;
  const draft = namesOf(contentOf(filesOf(dir, false)));
  const still = (kind: keyof Names) => record[kind].filter((one) => draft[kind].includes(one));
  return { groups: still('groups'), domains: still('domains') };
}

/** What `draft` adds above `allowed`, counting what other directories occupy. The only site may move elsewhere. */
function above(allowed: number, draft: string[], others: string[], proof: Set<string>) {
  const known = new Set([...others, ...draft.filter((one) => proof.has(one) || others.includes(one))]);
  return unique([...known, ...draft]).slice(Math.max(allowed, known.size));
}

const WHY = {
  missing: () => 'No license is set.',
  expired: (exp?: number | null) => `The license ended on ${new Date(exp! * 1000).toISOString().slice(0, 10)}.`,
  rejected: () => 'The license was rejected.',
  unreachable: () => 'The license server does not answer.',
};

export class LicenseRequired extends Error {
  /** Domains the license covers; 0 without a working one, and `reason` says why. */
  covers: number;
  reason: Terms['reason'];
  until: number | null | undefined;
  constructor(readonly added: Names, { domains, reason, exp }: Terms) {
    const what = [added.groups.length && `consent group ${added.groups.join(', ')}`, added.domains.length && `domain ${added.domains.join(', ')}`].filter(Boolean).join(' and ');
    super(`Not published: this publication adds ${what}. The free version covers one consent group and one domain. `
      + `${reason ? WHY[reason](exp) : `Your license covers ${domains} domains.`} What is already published keeps working and can be updated. `
      + `Set TRACKSTACK_LICENSE to a license that covers it: ${BUY_URL}`);
    this.name = 'LicenseRequired';
    this.covers = domains;
    this.reason = reason;
    this.until = exp;
  }
}

/**
 * Throws `LicenseRequired` when `content` of the directory `dir` does not fit, before anything goes out. `write` records it:
 * as its place next to what the draft still has, as proof next to all recorded before; without it nothing is written.
 */
export async function admit(dir: string, content: Content, { write, ...options }: LicenseOptions & { write?: boolean } = {}) {
  const home = options.dir ?? join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'trackstack');
  const path = join(home, 'published.json');
  const here = realpathSync(dir), draft = namesOf(content);

  const decide = (terms?: Terms) => {
    const record = readRecord(path);
    // A directory that is gone occupies nothing, yet its entry still proves what was published.
    const kept = held(here, record[here]);
    const others = Object.entries(record).filter(([key]) => existsSync(key) && key !== here).reduce((all, [, entry]) => merge(all, entry), kept);
    const proof = Object.values(record).map((entry) => entry.proven).reduce(merge, proofOf(here, content));
    const over = (kind: keyof Names, allowed: number) => above(allowed, draft[kind], others[kind], new Set(proof[kind]));
    const added = terms?.domains ? { groups: [], domains: over('domains', terms.domains) } : { groups: over('groups', 1), domains: over('domains', 1) };
    if (added.groups.length || added.domains.length) return { added };
    if (write) {
      const temp = `${path}.${process.pid}`;
      try {
        const entry: Entry = { ...merge(kept, draft), proven: merge(record[here]?.proven ?? NONE, draft) };
        writeFileSync(temp, `${JSON.stringify({ ...record, [here]: entry }, null, 2)}\n`, { mode: 0o600 });
        renameSync(temp, path);
      } catch {
        // No write access, as on a build server: what fits goes out without a record.
        try { rmSync(temp, { force: true }); } catch { /* An unreadable directory holds no temporary file. */ }
      }
    }
    return {};
  };
  const attempt = (terms?: Terms) => (write ? locked(home, () => decide(terms)) : decide(terms));

  if (!attempt().added) return;
  // The license server is asked only now: the publication is over the free limit and adds something.
  const terms = await license(options.token ?? process.env.TRACKSTACK_LICENSE, { ...options, dir: home })();
  const { added } = attempt(terms);
  if (added) throw new LicenseRequired(added, terms);
}
