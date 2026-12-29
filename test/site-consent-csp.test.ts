import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gtmInlineHashes, resolveGtmHashes, inlineScriptHashes, consentCspSources } from '../packages/site-consent/src/csp.js';
import type { SiteConsentConfig } from '../packages/site-consent/src/config.js';


// Recorded gtm.js of real containers (2026-11-26) without the tag runtime, with invented ids, hosts and names.
const fixture = (name: string) => readFileSync(new URL(`./fixtures/site-consent/${name}.txt`, import.meta.url), 'utf8');
const PIXEL = fixture('gtm-GTM-TEST001'); // one Custom HTML tag: the Meta Pixel
const SHOP = fixture('gtm-GTM-TEST002'); // four Custom HTML tags, one with a GTM variable
const EMPTY = fixture('gtm-empty-GTM-TEST000'); // what Google answers (HTTP 200) for a container that does not exist
// Reported by Chrome as the blocked script of the real Pixel tag.
const PIXEL_HASH = "'sha256-FCCH2WbzUc5o9tYmPVF8WV4bGkC/nweddeaybiRvCuo='";
const CHANGED = PIXEL.replace('100000000000002', '1111111111111111');
const sha = (code: string) => `'sha256-${createHash('sha256').update(code, 'utf8').digest('base64')}'`;

const dirs: string[] = [];
after(() => dirs.forEach(d => rmSync(d, { recursive: true, force: true })));
const scratch = () => { const d = mkdtempSync(join(tmpdir(), 'site-consent-gtm-')); dirs.push(d); return join(d, 'gtm-hashes.json'); };
const answer = (body: string, status = 200) => async () => new Response(body, { status });
const offline = async () => { throw new Error('getaddrinfo ENOTFOUND'); };
async function resolve(file: string, fetchImpl: () => Promise<Response>, gtmId = 'GTM-TEST001') {
  const warnings: string[] = [];
  const result = await resolveGtmHashes({ gtmId, snapshotFile: file, fetchImpl, warn: (m: string) => { warnings.push(m); } });
  return { ...result, warnings: warnings.join('\n') };
}

test('hash of the real Pixel tag equals the one the browser reports', () => {
  assert.deepEqual(gtmInlineHashes(PIXEL), [PIXEL_HASH]);
});

test('a tag with a GTM variable is listed for the run-time numbers gtm.js can give it', () => {
  const hashes = gtmInlineHashes(SHOP);
  const html: unknown[] = JSON.parse(`[${SHOP.match(/"vtp_html":\["template",(.*?)\],"vtp_/s)![1].replace(/\["escape",\["macro",\d+\],8,16\]/g, '0')}]`);
  assert.equal(html.filter((p) => p === 0).length, 1);
  const code = (k: number) => html.map((p) =>  (p === 0 ? `google_tag_manager["rm"]["252801283"](${k})` : p)).join('').match(/<script\b[^>]*>([\s\S]*?)<\/script>/)![1]!;
  for (const k of [1, 7, 12]) assert.ok(hashes.includes(sha(code(k))), `k=${k}`);
  assert.ok(!hashes.includes(sha(code(13))));
  assert.equal(hashes.length, 3 + 12);
});

test('external scripts, empty scripts, data blocks and broken input give nothing', () => {
  const container = (html: string) => `{"function":"__html","vtp_html":${JSON.stringify(html)}}`;
  assert.deepEqual(gtmInlineHashes(container('<script src="https://x.example/a.js"></script><script></script><script type="application/json">{"a":1}</script>')), []);
  assert.deepEqual(gtmInlineHashes('"vtp_html":"\\u00'), []);
});

test('first readable build saves the hashes next to the site and asks to commit them', async () => {
  const file = scratch();
  const r = await resolve(file, answer(PIXEL));
  assert.deepEqual([r.source, r.hashes, r.changed], ['container', [PIXEL_HASH], true]);
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual([saved.gtmId, saved.hashes], ['GTM-TEST001', [PIXEL_HASH]]);
  assert.match(saved.readAt, /^\d{4}-\d\d-\d\d$/);
  assert.match(r.warnings, /commit/);
});

test('unchanged container: no warning and the saved file stays untouched', async () => {
  const file = scratch();
  await resolve(file, answer(PIXEL));
  utimesSync(file, new Date(0), new Date(0));
  const r = await resolve(file, answer(PIXEL));
  assert.deepEqual([r.source, r.changed, r.warnings], ['container', false, '']);
  assert.equal(statSync(file).mtimeMs, 0);
});

test('a tag edited in GTM is detected by the next build against the saved file', async () => {
  const file = scratch();
  await resolve(file, answer(PIXEL));
  const r = await resolve(file, answer(CHANGED));
  assert.equal(r.changed, true);
  assert.notDeepEqual(r.hashes, [PIXEL_HASH]);
  assert.match(r.warnings, /changed.*\+1 .*-1 /);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).hashes, r.hashes);
});

for (const [name, fetchImpl] of [
  ['network failure', offline],
  ['HTTP 500', answer('oops', 500)],
  ['an HTML page instead of the container', answer('<html>blocked</html>')],
  ['an empty container', answer(EMPTY.replace('"10":"GTM-TEST000"', '"10":"GTM-TEST001"'))],
  ['another container', answer(SHOP)],
] as [string, () => Promise<Response>][]) test(`${name}: the build keeps the saved hashes, with a warning`, async () => {
  const file = scratch();
  await resolve(file, answer(PIXEL));
  const before = readFileSync(file, 'utf8');
  const r = await resolve(file, fetchImpl);
  assert.deepEqual([r.source, r.hashes, r.changed], ['snapshot', [PIXEL_HASH], false]);
  assert.match(r.warnings, /could not read.*GTM-TEST001.*saved/s);
  assert.equal(readFileSync(file, 'utf8'), before);
});

test('unreadable container is tried three times before the saved hashes', async () => {
  let calls = 0;
  await resolve(scratch(), async () => { calls++; throw new Error('x'); });
  assert.equal(calls, 3);
  calls = 0;
  const r = await resolve(scratch(), async () => (++calls < 3 ? new Response('', { status: 503 }) : new Response(PIXEL)));
  assert.deepEqual([calls, r.source], [3, 'container']);
});

test('unreadable and nothing saved: the build goes on and says what will be blocked', async () => {
  const file = scratch();
  const r = await resolve(file, offline);
  assert.deepEqual([r.source, r.hashes], ['none', []]);
  assert.match(r.warnings, /blocked/);
  assert.ok(!existsSync(file));
});

test('saved hashes of another container, or a damaged file, are not used', async () => {
  for (const content of [JSON.stringify({ gtmId: 'GTM-OTHER00', hashes: [PIXEL_HASH] }), '{ not json', JSON.stringify({ gtmId: 'GTM-TEST001', hashes: ["'unsafe-inline'"] })]) {
    const file = scratch();
    writeFileSync(file, content);
    const r = await resolve(file, offline);
    assert.deepEqual([r.source, r.hashes], ['none', []], content);
    assert.match(r.warnings, /ignored/);
  }
});

test('inline scripts of a built page, without external ones and data blocks', () => {
  const html = '<script>a()</script><script type="module">b()</script><script src="/x.js"></script><script type="application/ld+json">{}</script><script type="application/json" id="visitor-prefs-config">{}</script><script>a()</script>';
  assert.deepEqual(inlineScriptHashes(html).sort(), [sha('a()'), sha('b()')].sort());
});

test('CSP sources list only what the declared tools need', () => {
  const site: SiteConsentConfig = { policyHref: '/privacy', gtmId: 'GTM-TEST000', tools: ['ga4', 'meta-pixel'], sgtmOrigins: ['https://t.example.com'], umami: { websiteId: '00000000-0000-4000-8000-000000000000', src: 'https://stats.example/script.js' } };
  const full = consentCspSources(site);
  assert.deepEqual(full['script-src'], ['https://www.googletagmanager.com', 'https://connect.facebook.net', 'https://capi-automation.s3.us-east-2.amazonaws.com', 'https://stats.example']);
  assert.deepEqual(full['connect-src'], ['https://www.googletagmanager.com', 'https://t.example.com', 'https://www.facebook.com', 'https://stats.example']);
  assert.deepEqual(full['img-src'], ['https://www.googletagmanager.com', 'https://t.example.com', 'https://www.facebook.com']);
  assert.deepEqual(full['frame-src'], ['https://t.example.com']);
  assert.doesNotMatch(JSON.stringify(consentCspSources({ ...site, tools: ['ga4'] })), /facebook|capi-automation/);
  assert.doesNotMatch(full['connect-src'].join(' '), /capi-automation|amazonaws/);
  assert.match(consentCspSources({ ...site, sgtmOrigins: [] })['connect-src'].join(' '), /\*\.google-analytics\.com/);
  assert.doesNotMatch(JSON.stringify(full), /google-analytics|unsafe/);
  assert.deepEqual(consentCspSources({ umami: site.umami }), { 'script-src': ['https://stats.example'], 'connect-src': ['https://stats.example'], 'img-src': [], 'frame-src': [] });
});

test('CSP sources with a gateway path: the page host for scripts and connections, nothing else changes', () => {
  const site: SiteConsentConfig = { policyHref: '/privacy', gtmId: 'GTM-TEST000', tools: ['ga4', 'meta-pixel'], sgtmOrigins: ['https://t.example.com'], umami: { websiteId: '00000000-0000-4000-8000-000000000000', src: 'https://stats.example/script.js' } };
  const without = consentCspSources(site), withPath = consentCspSources({ ...site, gtmPath: '/r9b5/' });
  assert.deepEqual(withPath, { ...without, 'script-src': ["'self'", ...without['script-src']], 'connect-src': ["'self'", ...without['connect-src']] });
  assert.doesNotMatch(JSON.stringify(without), /'self'/);
  assert.deepEqual(consentCspSources({ gtmPath: '/r9b5/' }), consentCspSources({}), 'no container, nothing to allow');
});
