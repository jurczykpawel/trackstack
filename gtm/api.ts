import { createSign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import type { Api } from './lib.js';

const BASE = 'https://tagmanager.googleapis.com/tagmanager/v2/';
const SCOPE = 'https://www.googleapis.com/auth/tagmanager.';
export const READ = [`${SCOPE}readonly`];
export const WRITE = [`${SCOPE}readonly`, `${SCOPE}edit.containers`, `${SCOPE}edit.containerversions`, `${SCOPE}publish`];

/** Secret by Vaultwarden entry name (login password or the `access_token` field), read when needed and never written anywhere. */
export const bwSecret = (entry: string): string => {
  // A locked vault fails at once instead of asking for the master password; what `bw` says stays off the screen.
  const item = JSON.parse(execFileSync('bw', ['--nointeraction', 'get', 'item', entry], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  const value = item.login?.password || item.fields?.find((f: { name: string }) => f.name === 'access_token')?.value;
  if (!value) throw new Error(`Vaultwarden entry "${entry}" has no password or access_token field`);
  return value.trim();
};

/** Service account key: GTM_SA_KEY (JSON) or the Vaultwarden entry named in GTM_SA_BW_ENTRY. */
export const serviceAccountKey = (env = process.env): string => {
  if (env.GTM_SA_KEY) return env.GTM_SA_KEY;
  if (env.GTM_SA_BW_ENTRY) return bwSecret(env.GTM_SA_BW_ENTRY);
  throw new Error('Set GTM_SA_KEY (service account key JSON) or GTM_SA_BW_ENTRY (name of the Vaultwarden entry holding it).');
};

const b64 = (x: object) => Buffer.from(JSON.stringify(x)).toString('base64url');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** GTM API client: service account JWT, at most one request per gapMs, retries on 429/503 and on a 403 for a limit (the per-minute quota needs waits of tens of seconds). */
export function gtmApi(keyJson: string, scopes: string[], o: { fetch?: typeof fetch; gapMs?: number; base?: string } = {}): Api {
  const key = JSON.parse(keyJson);
  const doFetch = o.fetch ?? fetch;
  const gap = o.gapMs ?? 1000;
  let token: Promise<string> | undefined;
  let expires = 0, last = 0;
  const auth = async () => {
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: key.client_email, scope: scopes.join(' '), aud: key.token_uri, iat: now, exp: now + 3600 })}`;
    const assertion = `${unsigned}.${createSign('RSA-SHA256').update(unsigned).sign(key.private_key, 'base64url')}`;
    const res = await doFetch(key.token_uri, { method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }) });
    if (!res.ok) throw Object.assign(new Error(`token request failed: ${res.status}`), { status: res.status });
    const { access_token, expires_in = 3600 } = await res.json();
    if (!access_token) throw new Error('Missing Google token');
    expires = now + Math.min(3600, expires_in) - 60;
    return access_token as string;
  };
  return async (method, path, body) => {
    for (let attempt = 0; ; attempt++) {
      await sleep(Math.max(0, last + gap - Date.now()));
      last = Date.now();
      if (last / 1000 >= expires) token = undefined;
      if (!token) {
        expires = Infinity;
        token = auth().catch(error => { token = undefined; throw error; });
      }
      const res = await doFetch((o.base ?? BASE) + path, {
        method, redirect: 'error', headers: { authorization: `Bearer ${await token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (res.status === 401) token = undefined;
      const error = res.ok ? '' : await res.text();
      // Google reports a used up quota as 403 too.
      const limited = res.status === 429 || res.status === 503 || (res.status === 403 && /"reason":\s*"(rateLimitExceeded|userRateLimitExceeded|quotaExceeded)"/.test(error));
      if (limited && attempt < 6) { await sleep(Number(res.headers.get('retry-after') ?? 20 * (attempt + 1)) * 1000); continue; }
      if (!res.ok) throw Object.assign(new Error(`${method} ${path} -> ${res.status} ${error.slice(0, 300)}`), { status: res.status });
      const text = await res.text();
      return text ? JSON.parse(text) : {};
    }
  };
}
