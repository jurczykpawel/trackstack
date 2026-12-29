import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { gtmApi } from '../gtm/api.ts';
import { liveTargets } from '../operations.ts';

test('Google token lifecycle', async t => {
  const key = JSON.stringify({ token_uri: 'https://token.invalid', private_key: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({format:'pem', type:'pkcs8'}) });
  let calls = 0, now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const api = gtmApi(key, [], {gapMs: 0, fetch: (async (url, init) => {
    if (url === 'https://token.invalid') return ++calls === 1 ? new Response('', {status:401}) : Response.json({access_token:String(calls), expires_in:3600});
    return Response.json(new Headers(init?.headers).get('authorization'));
  }) as typeof fetch});
  await assert.rejects(api('GET','accounts'), /401/);
  assert.equal(await api('GET','accounts'), 'Bearer 2');
  now += 3590000;
  assert.equal(await api('GET','accounts'), 'Bearer 3');
});

test('a used up quota stays apart from a missing permission', async t => {
  const gtmKey = JSON.stringify({ token_uri: 'https://token.invalid', private_key: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({format:'pem', type:'pkcs8'}) });
  let reason = 'quotaExceeded';
  t.mock.method(globalThis, 'fetch', async (url: string) => url === 'https://token.invalid'
    ? Response.json({ access_token: 'fake', expires_in: 3600 })
    : new Response(`{"errors":[{"reason": "${reason}"}]}`, { status: 403, headers: { 'retry-after': '0' } }));
  let now = Date.now();
  t.mock.method(Date, 'now', () => now += 1100);
  const { gtm } = liveTargets({ gtmKey, cloudflareToken: '', secret: () => '' });
  await assert.rejects(gtm('GET', 'accounts'), { message: 'Google -> 429', status: 429 });
  reason = 'insufficientPermissions';
  await assert.rejects(gtm('GET', 'accounts'), { message: 'Google -> 403', status: 403 });
});
