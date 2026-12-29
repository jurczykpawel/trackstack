import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { admit } from '../licensing/limit.js';
import { bwSecret, gtmApi, READ, serviceAccountKey, WRITE } from './api.js';
import { applyContainer, containersOf, describe, jobsOf, loadTemplate, loadTracking, planContainer, readLive, type Api } from './lib.js';

export type Deps = { api: (write: boolean) => Api; secret: (entry: string) => string; out: (line: string) => void; stamp: string };
const USAGE = 'Usage: npm run gtm -- <discover|plan|apply> <source_brand|--all> --instance <directory> [--only web|server] [--publish] [--out <dir>]';

export async function main(argv: string[], d: Deps): Promise<number> {
  const [cmd, target, ...flags] = argv;
  if (!['discover', 'plan', 'apply'].includes(cmd) || !target) throw new Error(USAGE);
  const only = flags.includes('--only') ? flags[flags.indexOf('--only') + 1] : undefined;
  if (flags.includes('--only') && only !== 'web' && only !== 'server') throw new Error(USAGE);
  const instance = flags.includes('--instance') ? flags[flags.indexOf('--instance') + 1] : undefined;
  if (!instance) throw new Error(USAGE);
  // npm runs scripts in the package directory; a path is meant from where the command was typed.
  const dir = resolve(process.env.INIT_CWD ?? '.', instance);
  const brands = loadTracking(dir);
  const names = target === '--all' ? [...brands.keys()] : [target];
  const picked = (name: string) => { const brand = brands.get(name); return brand ? jobsOf(brand).filter(([k]) => !only || k === only) : []; };
  if (cmd === 'apply' && flags.includes('--publish')) await admit(dir, { groups: [], hosts: names.flatMap((name) => (picked(name).length ? brands.get(name)!.domain ?? [] : [])) }, { write: true });
  const secrets = new Set<string>();
  const say = (line: string) => d.out([...secrets].reduce((l, s) => l.split(s).join('***'), line));
  const api = d.api(cmd === 'apply');
  const containers = await containersOf(api);
  let differs = false;

  for (const name of names) {
    const brand = brands.get(name) ?? fail(`${name}: not in the tracking of ${instance}`);
    const jobs = picked(name);
    const unmade = (['ga4_measurement_id', 'meta_pixel_id'] as const).find((field) => brand[field] === 'new');
    if (cmd !== 'discover' && unmade) fail(`${name}: ${unmade} is still "new": run npm run trackstack -- publish, which makes it`);
    if (only && !jobs.length) say(`== ${name}: no ${only} container, skipped`);
    for (const [kind, publicId] of jobs) {
      const container = containers.get(publicId) ?? fail(`${publicId} is not visible to the service account`);
      say(`== ${name} ${kind} ${publicId} (${container.name})`);
      if (cmd === 'discover') {
        const live = await readLive(api, container.path);
        say(`live v${(live as any).containerVersionId ?? '-'}: ${['tag', 'trigger', 'variable', 'customTemplate'].map((k) => `${(live as any)[k]?.length ?? 0} ${k}`).join(', ')}`);
        const out = flags[flags.indexOf('--out') + 1];
        if (flags.includes('--out') && out) {
          mkdirSync(out, { recursive: true });
          const redacted = { ...live, variable: (live.variable ?? []).map((v) => (/token/i.test(v.name) && v.type === 'c' ? { ...v, parameter: [{ type: 'template', key: 'value', value: '<redacted>' }] } : v)) };
          writeFileSync(join(out, `${publicId}-${container.name.replace(/[^\w.-]/g, '_')}-v${(live as any).containerVersionId ?? 0}.json`), JSON.stringify(redacted, null, 1));
        }
        continue;
      }
      let secret: Record<string, string> = {};
      if (kind === 'server') {
        const entry = brand.capi_token_entry ?? fail(`${name}: server container needs capi_token_entry`);
        const value = d.secret(entry);
        secrets.add(value);
        secret = { capi_token: value };
      }
      const want = loadTemplate(kind, brand, secret);
      const ops = cmd === 'plan'
        ? await planContainer(api, container.path, want, kind === 'web' ? brand.retire : undefined)
        : (await applyContainer(api, container.path, want, { publish: flags.includes('--publish'), stamp: d.stamp }, kind === 'web' ? brand.retire : undefined)).ops;
      differs ||= ops.length > 0;
      for (const op of ops) say(describe(op));
      say(ops.length ? `${ops.length} difference(s)${cmd === 'apply' ? (flags.includes('--publish') ? ', published' : `, left in workspace trackstack-apply-${d.stamp}, not published`) : ''}` : 'no differences');
    }
  }
  return cmd === 'plan' && differs ? 2 : 0;
}

const fail = (msg: string): never => { throw new Error(msg); };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const key = serviceAccountKey();
  main(process.argv.slice(2), { api: (write) => gtmApi(key, write ? WRITE : READ), secret: bwSecret, out: console.log, stamp: new Date().toISOString().slice(0, 10) })
    .then((code) => process.exit(code), (e) => { console.error(String(e.message).split(key).join('***')); process.exit(1); });
}
