import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseClaims, verifyLicense, type JwksKey } from './format.ts';
import { getJwks, parseKeys, within, GRACE_MS, type Fetch, type Snapshot } from './jwks.ts';
import { getRevocations, orderHash, parseHashes } from './revocation.ts';
import { JWKS_URL, REVOCATIONS_URL, SELLER } from './seller.ts';
interface Cache {
  scope: string; keys?: Snapshot<JwksKey[]>; crl?: Snapshot<string[]>; confirmed?: { token: string; at: number };
}
function parseCache(raw: string | undefined, scope: string, hash: string): Cache {
  try {
    if (raw === undefined || raw.length > 131072) throw new Error('Invalid cache');
    const c = JSON.parse(raw) as Cache;
    if (c.scope !== scope) throw new Error('Different cache');
    const timestamp = (at: number) => Number.isSafeInteger(at) && at >= 0;
    if (c.keys) { parseKeys(c.keys.value); if (!timestamp(c.keys.at)) throw new Error('Invalid time'); }
    if (c.crl) { c.crl.value = parseHashes(c.crl.value, Infinity).filter(value => value === hash); if (!timestamp(c.crl.at)) throw new Error('Invalid time'); }
    if (c.confirmed && (!/^[a-f0-9]{64}$/.test(c.confirmed.token) || !timestamp(c.confirmed.at))) throw new Error('Invalid confirmation');
    return c;
  } catch { return { scope }; }
}
function mergeCrl(cache: Cache, prior?: Snapshot<string[]>): void {
  if (prior) cache.crl = { at: cache.crl?.at ?? prior.at, value: [...new Set([...(cache.crl?.value ?? []), ...prior.value])] };
}
/**
 * Runs `work` with `dir` to itself, across processes: the system drops the lock of a dead one. Where nothing can be
 * written, `work` runs without it.
 */
export function locked<T>(dir: string, work: () => T): T {
  let lock: DatabaseSync | undefined;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    lock = new DatabaseSync(join(dir, 'lock.sqlite'), { timeout: 10_000 });
    lock.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    lock?.close();
    lock = undefined;
    // Someone else holds it for too long: going ahead could let two publications past one limit.
    if ((error as { errcode?: number }).errcode === 5) throw error;
  }
  try { return work(); } finally { lock?.close(); }
}
/** How many domains the license covers, or why it covers none. */
export type Terms = { domains: number; exp?: number | null; reason?: 'missing' | 'expired' | 'rejected' | 'unreachable' };
/** The license of `token`, with what was last confirmed kept in `dir`. */
export function license(token: string | undefined, { dir, now = Date.now, fetch: fetchImpl = fetch }: { dir: string; now?: () => number; fetch?: Fetch }) {
  const value = token?.trim();
  const claims = value ? parseClaims(value) : null;
  const path = join(dir, 'license.json');
  const read = () => readFile(path, 'utf8').catch(() => undefined);
  let pending: Promise<Terms['reason']> | undefined;
  let revoked = false;
  async function check(value: string, order: string): Promise<Terms['reason']> {
    if (revoked) return 'rejected';
    const hash = orderHash(order), digest = orderHash(value), at = now();
    const scope = orderHash(JSON.stringify([SELLER, JWKS_URL, REVOCATIONS_URL, hash]));
    const cache = parseCache(await read(), scope, hash);
    if (cache.crl?.value.includes(hash)) return 'rejected';
    const { keys, crl } = cache.confirmed?.token === digest ? cache : { keys: undefined, crl: undefined };
    cache.keys = await getJwks(JWKS_URL, SELLER, fetchImpl, at, keys);
    if (!verifyLicense(value, cache.keys.value, at)) return 'rejected';
    cache.crl = await getRevocations(REVOCATIONS_URL, SELLER, hash, fetchImpl, at, crl);
    revoked = cache.crl.value.includes(hash);
    if (keys !== cache.keys || crl !== cache.crl) {
      if (!revoked && (keys !== cache.keys && crl !== cache.crl || cache.confirmed?.token === digest))
        cache.confirmed = { token: digest, at: Math.min(cache.keys.at, cache.crl.at) };
      // A cache that cannot be written only costs the days without the server.
      await save(current => {
        mergeCrl(cache, parseCache(current, scope, hash).crl);
        revoked = cache.crl!.value.includes(hash);
        return JSON.stringify(cache);
      }).catch(() => {});
    }
    if (revoked) return 'rejected';
    return cache.confirmed?.token === digest && within(cache.confirmed.at, now(), GRACE_MS) ? undefined : 'unreachable';
  }
  async function save(next: (current: string | undefined) => string) {
    const current = await read(), temp = path + '.' + randomUUID();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      await writeFile(temp, next(current), { mode: 0o600, flag: 'wx' });
      await rename(temp, path);
    } finally { await unlink(temp).catch(() => {}); }
  }
  return async (): Promise<Terms> => {
    if (!value) return { domains: 0, reason: 'missing' };
    if (!claims) return { domains: 0, reason: 'rejected' };
    const { exp, order, tier } = claims;
    if (exp !== null && exp <= now() / 1000) return { domains: 0, reason: 'expired', exp };
    const reason = await (pending ??= check(value, order).catch(() => 'unreachable' as const).finally(() => { pending = undefined; }));
    return reason ? { domains: 0, reason } : { domains: Number(tier), exp };
  };
}
