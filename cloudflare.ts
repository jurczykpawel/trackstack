// What publication does in Cloudflare beyond the upload of the Worker: the database of the consent log and the routes.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failOpen } from './cookiestack-edge/scripts/fail-open.mjs';
import type { WorkerConfig } from './cookiestack-edge/scripts/instance.ts';
import { CONSENT_PATH } from './cookiestack-edge/src/compose.ts';

/** One call of the Cloudflare API; an error carries the status only. */
export async function cloudflare(token: string, path: string, init: RequestInit & { headers?: Record<string, string> } = {}) {
  const res = await fetch(`https://api.cloudflare.com/client/v4/${path}`, { ...init, redirect: 'error', headers: { ...init.headers, authorization: `Bearer ${token}` } })
    .catch(() => { throw new Error('Cloudflare: connection failed'); });
  const answer = await res.json().catch(() => null) as { success?: boolean; result?: any } | null;
  if (!res.ok || !answer?.success) throw Object.assign(new Error(`Cloudflare -> ${res.status}`), { status: res.status });
  return answer.result;
}
export const json = (method: string, body: unknown): RequestInit & { headers: Record<string, string> } => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export const databaseName = (worker: string) => `${worker}-consent-log`;
export const findDatabase = async (token: string, account: string, name: string): Promise<string | undefined> =>
  (await cloudflare(token, `accounts/${account}/d1/database?name=${name}`)).find((found: { name: string }) => found.name === name)?.uuid;

/** Gives the consent log of an instance its database and names it in instance.json, where nothing else changes. */
export async function ensureDatabase(dir: string, token: string) {
  const file = join(dir, 'instance.json'), text = readFileSync(file, 'utf8');
  const { consentLog, hosting } = JSON.parse(text);
  if (!consentLog || hosting?.type !== 'cloudflare' || hosting.databaseId) return;
  const name = databaseName(hosting.worker);
  const id = await findDatabase(token, hosting.account_id, name)
    ?? (await cloudflare(token, `accounts/${hosting.account_id}/d1/database`, json('POST', { name, jurisdiction: 'eu' }))).uuid;
  writeFileSync(`${file}.tmp`, text.replace(new RegExp(`"account_id"\\s*:\\s*"${hosting.account_id}"`), (found) => `${found}, "databaseId": "${id}"`));
  renameSync(`${file}.tmp`, file);
  return name;
}

/**
 * Which routes of the Worker still have to be made or switched to fail open. A host whose file answers with our header
 * works without them, so a key that does not see the zone is enough there.
 */
export async function inspectRoutes(token: string, { name, routes }: Pick<WorkerConfig, 'name' | 'routes'>, get: typeof fetch) {
  const create: WorkerConfig['routes'] = [], close: WorkerConfig['routes'] = [], problems: string[] = [];
  await Promise.all(routes.map(async (route) => {
    const host = route.pattern.slice(0, route.pattern.indexOf('/'));
    const works = (await get(`https://${host}${CONSENT_PATH}`).catch(() => null))?.headers.has('x-cookiestack');
    try {
      const [zone] = await cloudflare(token, `zones?name=${route.zone_name}`);
      if (!zone) throw new Error('not found');
      const found = (await cloudflare(token, `zones/${zone.id}/workers/routes`)).find((one: { pattern: string }) => one.pattern === route.pattern);
      if (found && found.script !== name) problems.push(`${route.pattern} belongs to the Worker "${found.script}": remove that route in Cloudflare or take the host out of the instance`);
      else if (!found && !works) create.push(route);
      else if (found && found.request_limit_fail_open !== true) close.push(route);
    } catch (error) {
      if (!works) problems.push(`${host}: no route answers and the zone ${route.zone_name} cannot be read (${(error as Error).message}): add the domain to this Cloudflare account and give the token Zone: Read and Workers Routes: Edit`);
    }
  }));
  return { create, close, problems };
}

export async function ensureRoutes(token: string, config: Pick<WorkerConfig, 'name' | 'routes'>, get: typeof fetch) {
  const { create, close, problems } = await inspectRoutes(token, config, get);
  if (problems.length) throw new Error(problems.join('\n'));
  for (const { pattern, zone_name } of create) {
    const [zone] = await cloudflare(token, `zones?name=${zone_name}`);
    await cloudflare(token, `zones/${zone.id}/workers/routes`, json('POST', { pattern, script: config.name }));
  }
  const routes = [...create, ...close];
  if (routes.length) await failOpen({ name: config.name, routes }, token);
}
