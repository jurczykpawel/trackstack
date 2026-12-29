import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bootstrap, ownStyles } from '../packages/site-consent/src/loader.js';

const t = { consentModal: { title: 'Hi' }, preferencesModal: { title: 'Set', sections: [] } };
const good = { sourceBrand: 'example', gtmId: 'GTM-TEST123', tools: ['ga4'], sgtmOrigins: [], cookie: { name: 'ex_consent', storageKey: 'ex_cc' }, translations: { en: t } };
const page = (json: unknown) => {
 const document = { getElementById: (id: string) => (id === 'visitor-prefs-config' && json !== undefined ? { textContent: typeof json === 'string' ? json : JSON.stringify(json) } : null) };
 return { document, dataLayer: [] as unknown[], location: { hostname: 'www.example.org', protocol: 'https:' } } as unknown as Window & { dataLayer: unknown[] };
};

test('page entry resolves the data block, sets Consent Mode defaults and starts the banner', () => {
 const win = page(good);
 const started: unknown[] = [];
 bootstrap(win, (site) => started.push(site));
 assert.equal((win.dataLayer[0] as IArguments)[1], 'default');
 assert.deepEqual(win.dataLayer[1], { source_brand: 'example' });
 assert.equal(started.length, 1);
 assert.deepEqual((started[0] as { tools: string[]; sgtmOrigins: string[]; cookie: object }).tools, ['ga4']);
 assert.deepEqual((started[0] as { cookie: object }).cookie, { name: 'ex_consent', storageKey: 'ex_cc', days: 182 });
});

test('an invalid config logs a readable error and starts nothing', () => {
 for (const json of [{ ...good, gtmId: 'UA-1' }, '{oops', '']) {
  const win = page(json);
  const logged: string[] = [];
  const log = console.error;
  console.error = (...a: unknown[]) => { logged.push(a.join(' ')); };
  try { bootstrap(win, () => assert.fail('banner must not start')); } finally { console.error = log; }
  assert.match(logged.join(), /visitor-prefs/);
  assert.equal(win.dataLayer.length, 0);
 }
});

test('a page without the config block has nothing to start: no error, no data', () => {
 const win = page(undefined);
 const log = console.error;
 console.error = (...a: unknown[]) => assert.fail(a.join(' '));
 try { bootstrap(win, () => assert.fail('banner must not start')); } finally { console.error = log; }
 assert.equal(win.dataLayer.length, 0);
});

test('own banner styles come from their own data block; without it nothing is added', () => {
 const doc = (block?: string) => ({ getElementById: (id: string) => (id === 'visitor-prefs-styles' && block !== undefined ? { textContent: block } : null) }) as unknown as Document;
 assert.equal(ownStyles(doc()), '');
 assert.equal(ownStyles(doc(JSON.stringify('#cc-main{--cc-bg:#000}'))), '#cc-main{--cc-bg:#000}');
 assert.equal(ownStyles(doc('{oops')), '');
});
