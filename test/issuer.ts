// An invented seller: its own key, its own tokens, a `fetch` that answers like the license server.
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Keeps the record and the license cache of a test away from the real home directory. */
export function ownHome() {
  process.env.XDG_CONFIG_HOME = mkdtempSync(join(tmpdir(), 'config-'));
  delete process.env.TRACKSTACK_LICENSE;
}

export function issuer(now = Date.now()) {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const key = { kid: 'demo', alg: 'ES256', pem: pair.publicKey.export({ type: 'spki', format: 'pem' }) };
  const claims = { v: 1, kid: key.kid, product: 'trackstack', email: 'owner@example.org', order: 'demo-order', tier: '5', iat: Math.floor(now / 1000) - 60, exp: null };
  const token = (changes: Record<string, unknown> = {}, signer = pair.privateKey) => {
    const payload = Buffer.from(JSON.stringify({ ...claims, ...changes })).toString('base64url');
    return `${payload}.${sign('sha256', Buffer.from(payload), signer).toString('base64url')}`;
  };
  const server = { offline: false, revoked: false, calls: [] as string[] };
  const fetch = async (url: string) => {
    server.calls.push(url);
    if (server.offline) throw new Error('offline');
    return Response.json(url.includes('jwks') ? { keys: [key] } : { order_hashes: server.revoked ? [createHash('sha256').update(claims.order).digest('hex')] : [] });
  };
  return { token, fetch, server, key };
}
