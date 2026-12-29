import { validKey, type JwksKey } from './format.ts';
export const FRESH_MS = 300_000;
export const GRACE_MS = 7 * 86400_000;
export interface Snapshot<T> { at: number; value: T }
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;
export function within(at: unknown, now: number, duration: number): at is number {
  return typeof at === 'number' && Number.isSafeInteger(at) && at >= 0 && at <= now && now - at < duration;
}
export async function fetchJson(url: string, fetchImpl: Fetch): Promise<unknown> {
  const response = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!response.ok || !response.body) throw new Error('License response unavailable');
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read(); if (done) break;
      size += value.length; if (size > 65536) throw new Error('License response too large');
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally { await reader.cancel(); }
}
export function parseKeys(value: unknown): JwksKey[] {
  if (!Array.isArray(value) || !value.length || value.length > 100 || !value.every(validKey) || new Set(value.map(k => k.kid)).size !== value.length) throw new Error('Invalid license keys');
  return value;
}
export async function getJwks(url: string, seller: string, fetchImpl: Fetch, now: number, cached?: Snapshot<JwksKey[]>): Promise<Snapshot<JwksKey[]>> {
  if (cached && within(cached.at, now, FRESH_MS)) return cached;
  try {
    const endpoint = new URL(url); endpoint.searchParams.set('seller', seller);
    const body = await fetchJson(endpoint.toString(), fetchImpl) as { keys?: unknown };
    return { at: now, value: parseKeys(body?.keys) };
  } catch {
    if (cached && within(cached.at, now, GRACE_MS)) return cached;
    throw new Error('License keys unavailable');
  }
}
