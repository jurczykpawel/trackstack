import { createHash } from 'node:crypto';
import { fetchJson, FRESH_MS, GRACE_MS, within, type Fetch, type Snapshot } from './jwks.ts';
export const orderHash = (order: string): string => createHash('sha256').update(order, 'utf8').digest('hex');
export function parseHashes(value: unknown, limit = 1024): string[] {
  if (!Array.isArray(value) || value.length > limit || !value.every(v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v))) throw new Error('Invalid license list');
  return value;
}
export async function getRevocations(url: string, seller: string, hash: string, fetchImpl: Fetch, now: number, cached?: Snapshot<string[]>): Promise<Snapshot<string[]>> {
  if (cached && within(cached.at, now, FRESH_MS)) return cached;
  const endpoint = new URL(url); endpoint.searchParams.set('seller', seller); endpoint.searchParams.set('prefix', hash.slice(0, 4));
  try {
    const body = await fetchJson(endpoint.href, fetchImpl) as { order_hashes?: unknown };
    const hashes = parseHashes(body?.order_hashes);
    if (hashes.some(h => !h.startsWith(hash.slice(0, 4)))) throw new Error('Invalid license bucket');
    return { at: now, value: [...new Set([...(cached?.value ?? []), ...hashes])].filter(value => value === hash) };
  } catch {
    if (cached && within(cached.at, now, GRACE_MS)) return cached;
    throw new Error('License list unavailable');
  }
}
