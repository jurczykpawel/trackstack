// The archive of banner texts: what a publication leaves in the instance directory.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { deploy, loadInstance, textHashes } from '../cookiestack-edge/scripts/instance.ts';
import { consentTranslation } from '../packages/site-consent/src/text.js';

const sorted = (_: string, value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort()) : value);
type Archive = {
  texts: Record<string, { version: string; lang: string; tools: string[]; text: any }>;
  publications: { time: string; brand: string; group: string; hosts: string[]; texts: Record<string, string> }[];
};
function instance() {
  const dir = mkdtempSync(join(tmpdir(), 'consent-texts-'));
  cpSync('test/fixtures/client', dir, { recursive: true, filter: (path) => !path.endsWith('/dist') });
  return dir;
}
const archive = (dir: string): Archive => JSON.parse(readFileSync(join(dir, 'consent-texts.json'), 'utf8'));
// Who was asked is checked elsewhere: here the texts change and hosts move freely.
const publish = (dir: string, send = async () => {}) => deploy(loadInstance(dir, { compare: false }), send);
/** Changes the English description of the site and shop group. */
function say(dir: string, description: string) {
  const file = join(dir, 'brands', 'example.json');
  const brand = JSON.parse(readFileSync(file, 'utf8'));
  brand.groups[0].consent.translations.en.consentModal.description = description;
  writeFileSync(file, JSON.stringify(brand));
}
const OLD = 'We use cookies for statistics and ad measurement, only if you agree.';
const shop = (dir: string) => archive(dir).publications.filter(({ hosts }) => hosts.includes('shop.example.org'));
const shown = (dir: string) => shop(dir).map(({ texts }) => archive(dir).texts[texts.en!]!.text.consentModal.description);

test('the first publication keeps the text of every host and language under the hash of its content', async () => {
  const dir = instance();
  await publish(dir);
  const { texts, publications } = archive(dir);
  for (const [hash, content] of Object.entries(texts)) assert.equal(createHash('sha256').update(JSON.stringify(content, sorted)).digest('hex'), hash);
  assert.deepEqual(publications.flatMap(({ hosts }) => hosts).sort(), ['app.example.org', 'example.org', 'shop.example.org', 'www.example.org']);
  for (const position of publications) {
    assert.equal(position.brand, 'example');
    assert.match(position.time, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    for (const host of position.hosts) assert.deepEqual(textHashes(loadInstance(dir), host), position.texts);
    for (const [lang, hash] of Object.entries(position.texts)) assert.deepEqual([texts[hash]!.lang, texts[hash]!.version], [lang, '0.4.3']);
  }
  // Own texts: the languages of the instance. Built-in text: both, with the policy link and the tools of the host.
  const app = publications.find(({ group }) => group === 'app')!;
  assert.deepEqual(Object.keys(app.texts).sort(), ['en', 'pl']);
  assert.deepEqual(texts[app.texts.pl!]!.text, consentTranslation({ lang: 'pl', tools: ['ga4'], umami: false, sgtm: true, cookieName: 'example_app_consent', policyHref: 'https://app.example.org/privacy' }));
  assert.deepEqual(Object.keys(shop(dir)[0]!.texts), ['en']);
  assert.deepEqual(shown(dir), [OLD]);
});

test('a publication without a change adds nothing; a return to an old text adds a position with its old hash', async () => {
  const dir = instance();
  await publish(dir);
  const first = readFileSync(join(dir, 'consent-texts.json'), 'utf8');
  await publish(dir);
  assert.equal(readFileSync(join(dir, 'consent-texts.json'), 'utf8'), first);
  say(dir, 'The new wording.');
  await publish(dir);
  const texts = Object.keys(archive(dir).texts).length;
  say(dir, OLD);
  await publish(dir);
  assert.deepEqual(shown(dir), [OLD, 'The new wording.', OLD]);
  assert.equal(shop(dir)[2]!.texts.en, shop(dir)[0]!.texts.en);
  assert.equal(Object.keys(archive(dir).texts).length, texts);
});

test('hosts that leave a group and come back are recorded each time', async () => {
  const dir = instance();
  const file = join(dir, 'brands', 'example.json');
  const all = readFileSync(file, 'utf8');
  await publish(dir);
  const brand = JSON.parse(all);
  brand.groups[0].sites = brand.groups[0].sites.slice(0, 1);
  writeFileSync(file, JSON.stringify(brand));
  await publish(dir);
  writeFileSync(file, all);
  await publish(dir);
  const sizes = archive(dir).publications.filter(({ hosts }) => hosts.includes('example.org')).map(({ hosts }) => hosts.length);
  // With own texts the hosts of a group share one position.
  assert.deepEqual(sizes, [3, 2, 3]);
});

test('a publication that fails halfway keeps the text, which may already be live', async () => {
  const dir = instance();
  await publish(dir);
  say(dir, 'The new wording.');
  await assert.rejects(publish(dir, async () => { throw new Error('upload failed'); }), /upload failed/);
  assert.deepEqual(shown(dir), [OLD, 'The new wording.']);
  await publish(dir);
  assert.deepEqual(shown(dir), [OLD, 'The new wording.']);
});

test('a version whose built-in text is not the one of this code stops the publication of that text', () => {
  const loaded = loadInstance(instance());
  for (const entry of loaded.entries) entry.version = '9.9.9';
  assert.throws(() => textHashes(loaded, 'app.example.org'), /9\.9\.9.*built-in text/);
  assert.doesNotThrow(() => textHashes(loaded, 'shop.example.org'));
  assert.deepEqual(textHashes(loaded, 'unknown.example.org'), {});
});

test('every released module version names the revision of its built-in text', () => {
  const revisions = JSON.parse(readFileSync('cookiestack-edge/versions/text-revisions.json', 'utf8'));
  for (const name of readdirSync('cookiestack-edge/versions').filter((file) => file.endsWith('.txt'))) assert.ok(revisions[name.slice(0, -4)] > 0, name);
  assert.ok(existsSync('cookiestack-edge/versions/text-revisions.json'));
});
