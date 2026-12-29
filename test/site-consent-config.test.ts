import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { consentCspSources } from '../packages/site-consent/src/csp.js';
import { resolveSite, validateConfig, consentCategories, consentRevision, cookieConsentOptions, consentModeUpdate, type SiteConsentConfig } from '../packages/site-consent/src/config.js';
import { CONSENT_TEXT_REVISION, consentTranslation, consentLinkLabel } from '../packages/site-consent/src/text.js';

const UMAMI = '00000000-0000-4000-8000-000000000000';
const SGTM = 'https://t.example.org';
const SRC = 'https://stats.example.org/script.js';
const full: SiteConsentConfig = { gtmId: 'GTM-TEST000', tools: ['ga4', 'meta-pixel'], sgtmOrigins: [SGTM], umami: { websiteId: UMAMI, src: SRC }, policyHref: '/privacy' };
const TOOL_SETS: SiteConsentConfig['tools'][] = [['ga4', 'meta-pixel'], ['ga4'], ['meta-pixel']];
const options = (site: SiteConsentConfig = full, lang = 'pl', hostname = 'shop.example.com'): any => cookieConsentOptions(resolveSite({ ...site, lang }), hostname);
const translation = (site: SiteConsentConfig = full, lang = 'pl'): any => options(site, lang).language.translations[lang];
const allText = (t: any) => [...Object.values(t.consentModal), ...Object.values(t.preferencesModal).filter((v) => typeof v === 'string'), ...t.preferencesModal.sections.flatMap((s: any) => [s.title, s.description])].join('\n');
const own = { consentModal: { title: 'Cookies' }, preferencesModal: { title: 'Settings', sections: [] } };

test('site: the servers are always the site\'s own, never a default', () => {
  const tools: SiteConsentConfig = { gtmId: 'GTM-TEST000', tools: ['ga4'], policyHref: '/privacy' };
  assert.throws(() => resolveSite(tools), /sgtmOrigins: name the measurement server or \[\] for none/);
  assert.throws(() => consentCspSources(tools), /sgtmOrigins/);
  assert.throws(() => resolveSite({ umami: { websiteId: UMAMI } }), /umami\.src: name the script of your Umami/);
  assert.deepEqual(resolveSite({ ...tools, sgtmOrigins: [] }).sgtmOrigins, []);
  assert.deepEqual(resolveSite({}).sgtmOrigins, []);
});

test('site: shared defaults, only what differs is given', () => {
  const site = resolveSite(full);
  assert.deepEqual(site.sgtmOrigins, [SGTM]);
  assert.equal(site.umami?.src, SRC);
  assert.deepEqual(site.cookie, { name: 'cc_cookie', days: 182 });
  assert.deepEqual(resolveSite({ ...full, sgtmOrigins: ['https://t.example.net/x'], cookie: { name: 'acme_consent', days: 365 } }).sgtmOrigins, ['https://t.example.net']);
});

test('resolving a resolved site changes nothing (the page data block is resolved again in the browser)', () => {
  const site = resolveSite({ ...full, sourceBrand: 'acme', gtmPath: '/r9b5/', lang: 'en', cookie: { name: 'x_consent', domain: 'example.org', storageKey: 'x_cc' }, revision: 2, translations: { en: own } });
  assert.deepEqual(resolveSite(JSON.parse(JSON.stringify(site))), site);
});

test('site: without a usable GTM id no tool that needs consent is loaded', () => {
  for (const gtmId of [undefined, '', 'GTM-XXXXXXX']) {
    const site = resolveSite({ ...full, gtmId });
    assert.equal(site.gtmId, undefined, String(gtmId));
    assert.deepEqual(site.tools, []);
    assert.deepEqual(consentCategories(site), []);
  }
  assert.equal(resolveSite({ umami: { websiteId: undefined } }).umami, undefined);
});

test('site: a GTM id without a declared tool is a configuration error', () => {
  assert.throws(() => resolveSite({ gtmId: 'GTM-TEST000', sgtmOrigins: [] }), /tools/);
  assert.throws(() => resolveSite({ gtmId: 'GTM-TEST000', tools: ['hotjar' as never] }), /hotjar/);
});

test('gateway path: kept for a page with a container, absent unless given', () => {
  assert.equal(resolveSite(full).gtmPath, undefined);
  for (const gtmPath of ['/r9b5/', '/ayl3/', '/a/b_c-1/']) assert.equal(resolveSite({ ...full, gtmPath }).gtmPath, gtmPath);
  assert.equal(resolveSite({ ...full, gtmId: undefined, gtmPath: '/r9b5/' }).gtmPath, undefined);
});

test('gateway path: only a directory on the page host, anything else is a configuration error', () => {
  for (const gtmPath of ['r9b5/', '/r9b5', '/', '//evil.example/', 'https://evil.example/r9b5/', '/r9b5/?id=GTM-1', '/r9b5/#x', '/../r9b5/', '/r 9b5/']) {
    assert.throws(() => resolveSite({ ...full, gtmPath }), /gtmPath/, gtmPath);
  }
});

test('categories follow the declared tools: necessary, analytics for GA4, marketing for the Pixel', () => {
  assert.deepEqual(consentCategories(resolveSite(full)), ['analytics', 'marketing']);
  assert.deepEqual(consentCategories(resolveSite({ ...full, tools: ['ga4'] })), ['analytics']);
  assert.deepEqual(Object.keys(options({ ...full, tools: ['meta-pixel'] }).categories), ['necessary', 'marketing']);
  const { categories } = options();
  assert.deepEqual(categories.necessary, { enabled: true, readOnly: true });
  assert.equal(categories.analytics.enabled, false);
  assert.equal(categories.marketing.enabled, false);
});

test('revision changes with the text and with the set of tools, never zero (old cookies carry 0)', () => {
  const revisions = TOOL_SETS.map((tools) => consentRevision(resolveSite({ ...full, tools })));
  assert.equal(new Set(revisions).size, 3);
  for (const r of revisions) assert.ok(r > 0 && Math.floor(r / 10) === CONSENT_TEXT_REVISION, String(r));
  assert.equal(options().revision, consentRevision(resolveSite(full)));
});

test('the site raises revision to ask everyone again; own texts do not follow the module text', () => {
  const base = consentRevision(resolveSite(full));
  assert.equal(consentRevision(resolveSite({ ...full, revision: 3 })), base + 30);
  const mine = resolveSite({ ...full, translations: { en: own } });
  assert.equal(Math.floor(consentRevision(mine) / 10), 0);
  assert.equal(Math.floor(consentRevision({ ...mine, revision: 3 }) / 10), 3);
  assert.ok(consentRevision(mine) > 0);
});

test('cookie, equal weight buttons and cookie defaults of the manager', () => {
  const o = options({ ...full, cookie: { name: 'acme_consent', days: 365 } });
  assert.deepEqual(o.cookie, { name: 'acme_consent', domain: 'shop.example.com', expiresAfterDays: 365, sameSite: 'Lax', path: '/' });
  assert.equal(o.guiOptions.consentModal.equalWeightButtons, true);
  assert.equal(o.guiOptions.preferencesModal.equalWeightButtons, true);
});

test('cookie.domain shares the decision with subdomains, only on that domain', () => {
  const site = { ...full, cookie: { domain: 'example.com' } };
  for (const hostname of ['example.com', 'shop.example.com', 'a.b.example.com']) assert.equal(options(site, 'pl', hostname).cookie.domain, '.example.com', hostname);
  for (const hostname of ['preview.other.test', 'notexample.com', 'example.com.evil.test']) assert.equal(options(site, 'pl', hostname).cookie.domain, hostname, hostname);
});

const erased = (category: string, hostname: string, site = full) => options(site, 'pl', hostname).categories[category].autoClear;
test('withdrawal erases tracker cookies on the host and on every parent domain', () => {
  const analytics = erased('analytics', 'shop.sub.example.com');
  assert.equal(analytics.reloadPage, undefined, 'the reload belongs to core.ts, for every change while tags run');
  assert.deepEqual([...new Set(analytics.cookies.map((c: { domain?: string }) => c.domain))], [undefined, '.sub.example.com', '.example.com']);
  for (const domain of [undefined, '.example.com']) {
    const names = analytics.cookies.filter((c: { domain?: string }) => c.domain === domain).map((c: { name: string | RegExp }) => c.name);
    for (const name of ['_ga', '_ga_ABC123', '_gid', '_clck', '_clsk']) assert.ok(names.some((n: string | RegExp) => (n instanceof RegExp ? n.test(name) : n === name)), `${name} @ ${domain}`);
  }
  assert.deepEqual(erased('marketing', 'example.net').cookies.map((c: { name: string | RegExp; domain?: string }) => `${c.name}${c.domain ?? ''}`), ['_fbp', '_fbc', '_ttp', '/^ttcsid/', '_gcl_au']);
  for (const hostname of ['localhost', '127.0.0.1']) assert.ok(erased('analytics', hostname).cookies.every((c: { domain?: string }) => !c.domain), hostname);
});

test('withdrawal also erases on the shared cookie domain, even when the page runs on that domain itself', () => {
  const site = { ...full, cookie: { domain: 'example.com' } };
  for (const hostname of ['example.com', 'shop.example.com']) {
    const domains = new Set(erased('marketing', hostname, site).cookies.map((c: { domain?: string }) => c.domain));
    assert.ok(domains.has('.example.com'), hostname);
  }
});

test('consent mode: each signal follows its category', () => {
  assert.deepEqual(consentModeUpdate(['necessary']), { analytics_storage: 'denied', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', functionality_storage: 'granted', security_storage: 'granted' });
  const a = consentModeUpdate(['necessary', 'analytics']);
  assert.equal(`${a.analytics_storage}/${a.ad_storage}/${a.ad_user_data}/${a.ad_personalization}`, 'granted/denied/denied/denied');
  const m = consentModeUpdate(['necessary', 'marketing']);
  assert.equal(`${m.analytics_storage}/${m.ad_storage}/${m.ad_user_data}/${m.ad_personalization}`, 'denied/granted/granted/granted');
});

test('banner text, all tools', () => {
  assert.equal(translation().consentModal.description,
    '{{revisionMessage}} Umami liczy odwiedziny bez plików cookie. Za Twoją zgodą włączymy też Google Analytics (statystyki odwiedzin) i Meta Pixel (skuteczność reklam i remarketing). Zgodę cofniesz w każdej chwili linkiem „Ustawienia cookies” w stopce.');
  assert.equal(translation(full, 'en').consentModal.description,
    '{{revisionMessage}} Umami counts visits without cookies. With your consent we also turn on Google Analytics (visit statistics) and Meta Pixel (ad performance and remarketing). You can withdraw consent at any time with the “Cookie settings” link in the footer.');
});

test('texts name exactly the tools the page loads, in both languages', () => {
  const mentions: [string, RegExp][] = [['ga4', /Google Analytics|_ga\b/], ['meta-pixel', /Meta Pixel|_fb[pc]/]];
  for (const lang of ['pl', 'en']) for (const tools of TOOL_SETS) for (const umami of [full.umami, undefined]) {
    const t = translation({ ...full, tools, umami }, lang), text = allText(t), tag = `${lang} ${tools} umami=${Boolean(umami)}`;
    for (const [tool, pattern] of mentions) assert.equal(pattern.test(text), tools!.includes(tool as never), `${tag}: ${tool}`);
    assert.equal(/Umami/.test(text), Boolean(umami), tag);
    assert.doesNotMatch(text, /_gid|Conversions API|—|undefined/, tag);
    assert.deepEqual(t.preferencesModal.sections.map((s: { linkedCategory?: string }) => s.linkedCategory).filter(Boolean), ['necessary', ...consentCategories(resolveSite({ ...full, tools }))], tag);
  }
});

test('measurement server and cookie name appear only as configured; the policy link is the page one', () => {
  assert.match(allText(translation()), /nasz serwer pomiarowy/);
  assert.doesNotMatch(allText(translation({ ...full, sgtmOrigins: [] })), /serwer pomiarowy/);
  assert.match(allText(translation({ ...full, cookie: { name: 'acme_app_consent' } })), /<code>acme_app_consent<\/code>/);
  const t = consentTranslation({ lang: 'en', tools: ['ga4'], umami: false, sgtm: false, cookieName: 'cc_cookie', policyHref: '/en/privacy?a="b' });
  assert.match(String(t.consentModal.footer), /href="\/en\/privacy\?a=&quot;b"/);
  assert.match(allText(t), /href="\/en\/privacy/);
});

test('English has no Polish; unknown languages read Polish; link label per language', () => {
  assert.doesNotMatch(allText(translation(full, 'en')), /[ąćęłńóśźż]/i);
  assert.equal(translation(full, 'en-GB').consentModal.acceptAllBtn, 'Accept all');
  assert.equal(translation(full, 'de').consentModal.acceptAllBtn, 'Akceptuję wszystko');
  assert.equal(consentLinkLabel('pl'), 'Ustawienia cookies');
  assert.equal(consentLinkLabel('en'), 'Cookie settings');
});

// A visitor who agreed to another text must see the banner again. Any change of a word changes this digest: raise
// CONSENT_TEXT_REVISION in text.ts and pin the new pair here.
test('a changed consent text comes with a new revision', () => {
  const texts = ['pl', 'en'].flatMap((lang) => TOOL_SETS.flatMap((tools) => [true, false].flatMap((umami) => [true, false].map((sgtm) =>
    consentTranslation({ lang, tools: tools!, umami, sgtm, cookieName: 'cc_cookie', policyHref: '/privacy' })))));
  const digest = createHash('sha256').update(JSON.stringify(texts)).digest('hex').slice(0, 16);
  assert.deepEqual([CONSENT_TEXT_REVISION, digest], [1, '2ae9d05c57937983']);
  const tiktok = ['pl', 'en'].flatMap((lang) => [['tiktok-pixel' as const], ['ga4' as const, 'meta-pixel' as const, 'tiktok-pixel' as const]].map((tools) =>
    consentTranslation({ lang, tools, umami: false, sgtm: false, cookieName: 'cc_cookie', policyHref: '/privacy' })));
  assert.equal(createHash('sha256').update(JSON.stringify(tiktok)).digest('hex').slice(0, 16), 'b9147edc82430d94');
});

test('own translations replace the dictionary; the document language picks one, the first is the fallback', () => {
  const site = { ...full, policyHref: undefined, translations: { en: own, pl: { ...own, consentModal: { title: 'Ciasteczka' } } } };
  const pick = (docLang: string) => cookieConsentOptions(resolveSite(site), 'www.example.org', docLang);
  assert.equal(pick('pl-PL').language?.default, 'pl');
  assert.equal(pick('de').language?.default, 'en');
  assert.deepEqual(Object.keys(pick('pl').language?.translations ?? {}), ['en', 'pl']);
  assert.equal((pick('pl').language?.translations?.pl as typeof own).consentModal.title, 'Ciasteczka');
  assert.equal(cookieConsentOptions(resolveSite(full), 'www.example.org', 'en-GB').language?.default, 'en');
  assert.equal(cookieConsentOptions(resolveSite({ ...full, lang: 'pl' }), 'www.example.org', 'en').language?.default, 'pl');
});

test('config validation names every invalid field', () => {
  assert.equal(validateConfig(full), full);
  assert.throws(() => validateConfig({ ...full, sourceBrand: '', gtmId: 'UA-1', translations: {} }), /sourceBrand.*gtmId.*translations/s);
  assert.throws(() => validateConfig({ ...full, umami: { websiteId: 'x', src: 'http://stats.example.org' } }), /umami\.websiteId.*umami\.src/s);
  assert.throws(() => validateConfig({ ...full, cookie: { name: 'Bad Name', storageKey: 'bad key', domain: '.example.com', days: 0 } }), /cookie\.name.*cookie\.storageKey.*cookie\.domain.*cookie\.days/s);
  assert.throws(() => validateConfig({ ...full, revision: -1, sgtmOrigins: ['not a url'] }), /revision.*sgtmOrigins|sgtmOrigins.*revision/s);
  assert.doesNotThrow(() => validateConfig({ ...full, policyHref: undefined }));
  assert.doesNotThrow(() => validateConfig({ ...full, policyHref: undefined, translations: { en: own } }));
});

test('policyHref is needed only where the generated text is made, not to read the config or build the CSP', () => {
  const { policyHref: _, ...bare } = full;
  assert.ok(consentCspSources(bare)['connect-src'].length > 0);
  assert.doesNotThrow(() => resolveSite(bare));
  assert.throws(() => cookieConsentOptions(resolveSite(bare), 'www.example.org', 'pl'), /policyHref/);
  assert.doesNotThrow(() => cookieConsentOptions(resolveSite({ ...bare, translations: { en: own } }), 'www.example.org', 'en'));
  assert.doesNotThrow(() => cookieConsentOptions(resolveSite({ umami: full.umami }), 'www.example.org', 'en'));
});

test('withdrawn consent also erases _gcl_au (Google Ads conversion cookie)', () => {
  const erased = (category: string) => options().categories[category].autoClear.cookies.map((c: any) => c.name);
  assert.ok(erased('marketing').includes('_gcl_au'));
  assert.ok(!erased('analytics').includes('_gcl_au'));
});

const TIKTOK_SETS: SiteConsentConfig['tools'][] = [['tiktok-pixel'], ['meta-pixel', 'tiktok-pixel'], ['ga4', 'meta-pixel', 'tiktok-pixel']];
const marketing = (tools: SiteConsentConfig['tools'], lang: string) => translation({ ...full, tools }, lang).preferencesModal.sections.find((s: any) => s.linkedCategory === 'marketing');

test('TikTok Pixel is named in the banner and the marketing section, alone and with Meta, in both languages', () => {
  for (const [lang, name] of [['pl', 'TikTok Pixel'], ['en', 'TikTok Pixel']]) for (const tools of TIKTOK_SETS) {
    const tag = `${lang} ${tools}`;
    assert.match(translation({ ...full, tools }, lang).consentModal.description, new RegExp(name), tag);
    assert.match(marketing(tools, lang).description, /<code>_ttp<\/code>/, tag);
    assert.equal(/Meta Pixel/.test(marketing(tools, lang).description), tools!.includes('meta-pixel'), tag);
    assert.match(marketing(tools, lang).description, tools!.includes('meta-pixel') ? /Both load|Oba włączają się/ : /It loads|Włącza się/, tag);
  }
  assert.deepEqual(consentCategories(resolveSite({ ...full, tools: ['tiktok-pixel'] })), ['marketing']);
  assert.match(translation({ ...full, tools: ['ga4', 'meta-pixel', 'tiktok-pixel'] }, 'en').consentModal.description, /Google Analytics \(visit statistics\), Meta Pixel \(ad performance and remarketing\) and TikTok Pixel/);
});

test('sites without TikTok keep their 0.2.1 revision and marketing text, so nobody is asked again', () => {
  const rev = (tools: SiteConsentConfig['tools']) => consentRevision(resolveSite({ ...full, tools }));
  assert.deepEqual([rev(['ga4']), rev(['meta-pixel']), rev(['ga4', 'meta-pixel'])], [11, 12, 13]);
  assert.equal(rev(['ga4', 'meta-pixel', 'tiktok-pixel']), 17);
  assert.equal(marketing(['meta-pixel'], 'en').description, 'Meta Pixel measures how our ads perform and lets us show them again to people who visited the site (remarketing). It sends data about your visit to Meta and sets the <code>_fbp</code> cookie, plus <code>_fbc</code> if you arrive from a link on Facebook or Instagram. It loads through Google Tag Manager only after you agree.');
  assert.equal(marketing(['meta-pixel'], 'pl').description, 'Meta Pixel mierzy skuteczność naszych reklam i pozwala pokazywać je ponownie osobom, które odwiedziły stronę (remarketing). Wysyła dane o wizycie do Meta i zapisuje plik cookie <code>_fbp</code>, a gdy wejdziesz z linku na Facebooku albo Instagramie, także <code>_fbc</code>. Włącza się przez Google Tag Manager dopiero po Twojej zgodzie.');
});
