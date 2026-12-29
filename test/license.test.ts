import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { license } from '../licensing/gate.ts';
import { issuer } from './issuer.ts';

const temp = () => mkdtempSync(join(tmpdir(), 'license-'));
const NOW = 1800000000000;

test('the signature, the product and the number of domains decide', async () => {
  const { token, fetch, server } = issuer(NOW);
  const check = (value?: string) => license(value, { dir: temp(), now: () => NOW, fetch })();
  assert.deepEqual(await check(token()), { domains: 5, exp: null });
  assert.deepEqual(await check(token({ product: 'trackstack-20', tier: '20', domain: 'elsewhere.example' })), { domains: 20, exp: null });
  assert.deepEqual(await check(), { domains: 0, reason: 'missing' });
  assert.deepEqual(await check(token({ exp: NOW / 1000 })), { domains: 0, reason: 'expired', exp: NOW / 1000 });
  const other = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;
  for (const value of [token({ product: 'other' }), token({ product: 'trackstacks' }), token({ tier: null }), token({ tier: 'pro' }), token({ tier: '0' }), token({ tier: '2.5' }), token({ iat: NOW / 1000 + 60 }), token({}, other), `${token()}x`, 'anything'])
    assert.deepEqual(await check(value), { domains: 0, reason: 'rejected' }, value);
  assert.ok(server.calls.every((url) => url.startsWith('https://sellf.techskills.academy/api/licenses/') && url.includes('seller=83789f79-bdd7-4918-af1f-e56325fa5070')));
});

test('a token with a character added is not the token, however long its signature came out', async () => {
  const { token, fetch } = issuer(NOW);
  const dir = temp();
  for (let i = 0; i < 40; i++) assert.equal((await license(`${token()}x`, { dir, now: () => NOW, fetch })()).domains, 0);
});

test('seven days from the last confirmation, a refund for good, no token on disk', async () => {
  const { token, fetch, server } = issuer(NOW);
  let now = NOW;
  const dir = temp(), value = token();
  const check = () => license(value, { dir, now: () => now, fetch })();
  assert.equal((await check()).domains, 5);
  server.offline = true;
  now += 7 * 86400000 - 1;
  assert.equal((await check()).domains, 5);
  now += 2;
  assert.deepEqual(await check(), { domains: 0, reason: 'unreachable' });
  server.offline = false;
  server.revoked = true;
  assert.deepEqual(await check(), { domains: 0, reason: 'rejected' });
  server.revoked = false;
  now += 600000;
  assert.deepEqual(await check(), { domains: 0, reason: 'rejected' });
  assert.ok(!readFileSync(join(dir, 'license.json'), 'utf8').includes(value));
});

test('a cache that cannot be written does not turn a good license down', async () => {
  const { token, fetch } = issuer(NOW);
  const file = join(temp(), 'file');
  writeFileSync(file, '');
  assert.equal((await license(token(), { dir: join(file, 'config'), now: () => NOW, fetch })()).domains, 5);
});
