import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveSite, type SiteConsentConfig } from '../packages/site-consent/src/config.js';
import { createConsent } from '../packages/site-consent/src/core.js';

const UMAMI = '00000000-0000-4000-8000-000000000000';
const config: SiteConsentConfig = {
 sourceBrand: 'example',
 gtmId: 'GTM-TEST123',
 tools: ['ga4', 'meta-pixel'],
 sgtmOrigins: ['https://t.example.org'],
 umami: { websiteId: UMAMI, src: 'https://stats.example.org/script.js' },
 cookie: { name: 'ex_consent', storageKey: 'ex_cc_v2', domain: 'example.org' },
 policyHref: '/privacy',
};
const GOOGLE = 'https://www.googletagmanager.com/gtm.js?id=GTM-TEST123';
type El = { tag: string; src?: string; href?: string; rel?: string; httpEquiv?: string; content?: string; async?: boolean; dataset: Record<string, string>; onload?: (() => void) | null; onerror?: (() => void) | null; remove(): void; removed?: boolean };
type Timer = { fn: () => void; ms: number; cleared: boolean };
const browser = (opts: { cookie?: string; stored?: string; host?: string; lang?: string; running?: string[]; owed?: boolean; answer?: number } = {}) => {
 const appended: El[] = [];
 const calls: unknown[][] = [];
 const timers: Timer[] = [];
 const clicks: ((event: unknown) => void)[] = [];
 const frames: El[] = [{ tag: 'iframe', dataset: {}, remove() { this.removed = true; } }];
 const reloads: number[] = [];
 const signals: { type: string; layer: number; flag?: boolean }[] = [];
 const store = new Map<string, string>(opts.stored ? [['ex_cc_v2', opts.stored]] : []);
 const writes: string[] = [];
 const sent: { url: string; method?: string; keepalive?: boolean; scripts: number }[] = [];
 if (opts.owed) store.set('ex_consent_forget', '1');
 const document = {
  referrer: '',
  documentElement: { lang: opts.lang ?? 'en' },
  get cookie() { return opts.cookie ?? ''; },
  set cookie(v: string) { writes.push(v); },
  createElement: (tag: string): El => ({ tag, dataset: {}, remove() { this.removed = true; } }),
  head: { appendChild: (el: El) => { appended.push(el); return el; } },
  querySelectorAll: () => frames,
 };
 const window = {
  document, dataLayer: [] as unknown[],
  google_tag_manager: Object.fromEntries((opts.running ?? []).map((id) => [id, {}])),
  location: { href: 'https://www.example.org/', hostname: opts.host ?? 'www.example.org', protocol: 'https:', reload: () => { reloads.push(appended.length); } },
  localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } },
  fbq: (...a: unknown[]) => { calls.push(['fbq', ...a]); },
  ttq: { grantConsent: () => { calls.push(['ttq', 'grant']); }, revokeConsent: () => { calls.push(['ttq', 'revoke']); } },
  setTimeout: (fn: () => void, ms: number) => timers.push({ fn, ms, cleared: false }) - 1,
  clearTimeout: (id?: number) => { const timer = timers[id!]; if (timer) timer.cleared = true; },
  addEventListener: (type: string, fn: (event: unknown) => void) => { if (type === 'click') clicks.push(fn); },
  fetch: async (url: string, init: { method?: string; keepalive?: boolean }) => { sent.push({ url, method: init.method, keepalive: init.keepalive, scripts: appended.length }); if (!opts.answer && opts.answer !== undefined) throw new Error('offline'); return { status: opts.answer ?? 204 }; },
  dispatchEvent: (event: Event) => { signals.push({ type: event.type, layer: window.dataLayer.length, flag: (window as { visitorPrefsGtm?: boolean }).visitorPrefsGtm }); return true; },
 } as unknown as Window & { dataLayer: unknown[]; google_tag_manager: Record<string, unknown> };
 const loaded = () => appended.filter((e) => e.tag === 'script' && /googletagmanager|\/gw\//.test(e.src ?? ''));
 const events = () => window.dataLayer.filter((e) => (e as { event?: string }).event === 'cookieconsent_change');
 const updates = () => window.dataLayer.filter((e) => (e as IArguments)[0] === 'consent' && (e as IArguments)[1] === 'update').map((e) => (e as IArguments)[2]);
 const pending = () => timers.filter((t) => !t.cleared);
 return { window, sent, signals, appended, calls, store, writes, frames, reloads, timers, clicks, loaded, events, updates, pending };
};
const consent = (b: ReturnType<typeof browser>, extra: SiteConsentConfig = {}) => createConsent(resolveSite({ ...config, ...extra }), b.window);
const cookie = (categories: string[], extra: Record<string, unknown> = {}) => ({ categories, revision: 0, consentId: 'id-1', consentTimestamp: '2026-12-01T10:00:00.000Z', lastConsentTimestamp: '2026-12-01T10:00:00.000Z', expirationTime: Date.now() + 864e5, ...extra });
const decide = (b: ReturnType<typeof browser>, categories: string[], changed: string[] = [], extra: SiteConsentConfig = {}) => {
 const site = consent(b, extra);
 site.start();
 const options = site.options();
 return { options, give: (c: string[], changedCategories: string[] = []) => options.onChange?.({ cookie: cookie(c), changedCategories } as never), first: (c: string[]) => options.onConsent?.({ cookie: cookie(c) } as never) };
};

test('start sets denied defaults and the brand, then counts visits without cookies, before any consent', () => {
 const b = browser();
 consent(b).start();
 const defaults = b.window.dataLayer[0] as IArguments;
 assert.equal(defaults[0], 'consent');
 assert.equal(defaults[1], 'default');
 for (const key of ['analytics_storage', 'ad_storage', 'ad_user_data', 'ad_personalization']) assert.equal(defaults[2][key], 'denied');
 assert.deepEqual(b.window.dataLayer[1], { source_brand: 'example' });
 assert.equal(b.appended.length, 1);
 assert.equal(b.appended[0].src, config.umami!.src);
 assert.equal(b.appended[0].dataset.websiteId, UMAMI);
 assert.equal(b.appended[0].dataset.domains, 'www.example.org');
 assert.equal(b.loaded().length, 0);
});

test('a page with Umami only counts visits and sets no Consent Mode, a page with nothing does nothing', () => {
 const only = browser();
 consent(only, { gtmId: undefined, tools: undefined, umami: { websiteId: UMAMI, src: 'https://stats.example.org/script.js', domains: 'a.test,b.test' } }).start();
 assert.equal(only.window.dataLayer.length, 0);
 assert.equal(only.appended[0].dataset.domains, 'a.test,b.test');
 const none = browser();
 consent(none, { gtmId: undefined, tools: undefined, umami: undefined }).start();
 assert.equal(none.appended.length, 0);
});

test('rejecting keeps GTM away and revokes advertising signals', () => {
 const b = browser();
 const d = decide(b, []);
 d.options.onFirstConsent?.({ cookie: cookie(['necessary']) } as never);
 d.first(['necessary']);
 assert.equal(b.loaded().length, 0);
 assert.deepEqual(b.calls, [['fbq', 'consent', 'revoke'], ['ttq', 'revoke']]);
 assert.equal(b.updates().at(-1).analytics_storage, 'denied');
 assert.equal(b.updates().at(-1).ad_storage, 'denied');
});

test('first acceptance without reload loads GTM once and reports one consent event', () => {
 const b = browser();
 const d = decide(b, []);
 d.first(['necessary', 'analytics', 'marketing']);
 assert.equal(b.loaded().length, 1);
 assert.equal(b.loaded()[0].src, GOOGLE);
 assert.equal(b.events().length, 1);
 assert.deepEqual(b.events()[0], { event: 'cookieconsent_change', cookie_categories: ['necessary', 'analytics', 'marketing'], source_brand: 'example' });
 assert.deepEqual(b.updates().at(-1), { analytics_storage: 'granted', ad_storage: 'granted', ad_user_data: 'granted', ad_personalization: 'granted', functionality_storage: 'granted', security_storage: 'granted' });
 assert.deepEqual(b.calls, [['fbq', 'consent', 'grant'], ['ttq', 'grant']]);
 assert.equal(b.reloads.length, 0);
});

test('gtm.js is queued on the dataLayer before the container is requested, once', () => {
 const b = browser();
 const d = decide(b, []);
 d.first(['necessary', 'analytics']);
 d.first(['necessary', 'analytics', 'marketing']);
 const starts = b.window.dataLayer.filter((e) => (e as { event?: string }).event === 'gtm.js');
 assert.equal(starts.length, 1);
 assert.equal(typeof (starts[0] as { 'gtm.start': number })['gtm.start'], 'number');
 assert.equal(b.loaded().length, 1);
});

test('the GTM start signal is sent once, after gtm.js is queued with the flag already set, and never on denial', () => {
 const b = browser();
 const d = decide(b, []);
 d.first(['necessary']);
 assert.deepEqual(b.signals, []);
 assert.equal((b.window as { visitorPrefsGtm?: boolean }).visitorPrefsGtm, undefined);
 d.first(['necessary', 'analytics']);
 d.first(['necessary', 'analytics', 'marketing']);
 const start = b.window.dataLayer.findIndex((e) => (e as { event?: string }).event === 'gtm.js');
 assert.deepEqual(b.signals, [{ type: 'visitor-prefs:gtm', layer: start + 1, flag: true }]);
 assert.equal((b.window as { visitorPrefsGtm?: boolean }).visitorPrefsGtm, true);
});

test('a decision changed before any tag runs carries source_brand and loads GTM', () => {
 const b = browser();
 const d = decide(b, []);
 d.first(['necessary']);
 d.give(['necessary', 'analytics'], ['analytics']);
 assert.deepEqual(b.events().at(-1), { event: 'cookieconsent_change', cookie_categories: ['necessary', 'analytics'], source_brand: 'example' });
 assert.equal(b.loaded().length, 1);
 assert.equal(b.reloads.length, 0);
 assert.equal(b.updates().at(-1).analytics_storage, 'granted');
});

test('every consent event names the brand; a page without one sends none', () => {
 const b = browser();
 decide(b, [], [], { sourceBrand: undefined }).first(['necessary']);
 assert.deepEqual(b.events()[0], { event: 'cookieconsent_change', cookie_categories: ['necessary'] });
});

test('withdrawing while tags run denies the signals, silences the page and reloads once', () => {
 const b = browser();
 const d = decide(b, []);
 d.first(['necessary', 'analytics', 'marketing']);
 const events = b.events().length;
 d.give(['necessary'], ['analytics', 'marketing']);
 assert.equal(b.updates().at(-1).ad_storage, 'denied');
 assert.equal(b.updates().at(-1).analytics_storage, 'denied');
 assert.deepEqual(b.calls.slice(-2), [['fbq', 'consent', 'revoke'], ['ttq', 'revoke']]);
 assert.equal(b.frames[0].removed, true);
 const silence = b.appended.find((e) => e.tag === 'meta')!;
 assert.equal(silence.httpEquiv, 'Content-Security-Policy');
 assert.equal(silence.dataset.tsaSilence, '', 'external checkers recognise the module\'s own policy by this marker');
 assert.match(silence.content!, /connect-src 'none'; img-src 'none'; script-src 'none'; frame-src 'none'/);
 assert.equal(b.loaded().length, 1);
 assert.equal(b.events().length, events, 'the reloaded page reports the decision once');
 assert.deepEqual(b.reloads.length, 1);
 assert.ok(b.reloads[0] > b.appended.indexOf(silence), 'the page is silenced before it is reloaded');
 assert.equal(JSON.parse(b.store.get('ex_cc_v2')!).categories.length, 1, 'the reloaded page finds the new decision');
});

test('adding a category while tags run reloads without silencing the page', () => {
 const b = browser();
 const d = decide(b, []);
 d.first(['necessary', 'analytics']);
 d.give(['necessary', 'analytics', 'marketing'], ['marketing']);
 assert.equal(b.reloads.length, 1);
 assert.equal(b.appended.some((e) => e.tag === 'meta'), false);
 assert.equal(b.updates().at(-1).ad_storage, 'granted');
});

test('a gateway path is preloaded, becomes the container only when it answers, and Google is the fallback', () => {
 const answered = browser();
 decide(answered, [], [], { gtmPath: '/gw/' }).first(['analytics']);
 const preload = answered.appended.find((e) => e.rel === 'preload')!;
 assert.deepEqual([preload.href, answered.loaded().length], ['/gw/?id=GTM-TEST123', 0]);
 preload.onload?.();
 assert.equal(answered.loaded()[0].src, '/gw/?id=GTM-TEST123');
 assert.equal(answered.pending().length, 0, 'the timeout is cancelled by the answer');
 answered.window.google_tag_manager['GTM-TEST123'] = {};
 answered.loaded()[0].onload?.();
 assert.equal(answered.loaded().length, 1);

 const failed = browser();
 decide(failed, [], [], { gtmPath: '/gw/' }).first(['analytics']);
 failed.appended.find((e) => e.rel === 'preload')!.onerror?.();
 assert.deepEqual(failed.loaded().map((e) => e.src), [GOOGLE]);

 const notContainer = browser();
 decide(notContainer, [], [], { gtmPath: '/gw/' }).first(['analytics']);
 notContainer.appended.find((e) => e.rel === 'preload')!.onload?.();
 notContainer.loaded()[0].onload?.();
 assert.deepEqual(notContainer.loaded().map((e) => e.src), ['/gw/?id=GTM-TEST123', GOOGLE]);
});

test('a gateway that does not answer in 3 s is dropped for good: a late answer cannot start a second container', () => {
 const b = browser();
 decide(b, [], [], { gtmPath: '/gw/' }).first(['analytics']);
 const preload = b.appended.find((e) => e.rel === 'preload')!;
 const [timer] = b.pending();
 assert.equal(timer.ms, 3000);
 timer.fn();
 assert.equal(preload.removed, true);
 assert.deepEqual(b.loaded().map((e) => e.src), [GOOGLE]);
 preload.onload?.();
 preload.onerror?.();
 assert.deepEqual(b.loaded().map((e) => e.src), [GOOGLE]);
});

test('clicks in the banner pause the Pixel and resume it only while marketing is accepted', () => {
 for (const accepted of [true, false]) {
  const b = browser();
  consent(b).pausePixelOnClicks(() => accepted);
  const click = (inside: boolean) => b.clicks[0]({ target: { closest: (selector: string) => (inside && selector === '#cc-main' ? {} : null) } });
  click(false);
  assert.deepEqual(b.calls, []);
  click(true);
  assert.deepEqual(b.calls, [['fbq', 'consent', 'revoke']]);
  b.timers[0].fn();
  assert.deepEqual(b.calls.at(-1), accepted ? ['fbq', 'consent', 'grant'] : ['fbq', 'consent', 'revoke']);
 }
});

test('stored decision restores the same consent record, revision and expiry', () => {
 const saved = cookie(['necessary'], { revision: 2 });
 const b = browser({ stored: JSON.stringify(saved) });
 consent(b, { revision: 2 }).restore();
 assert.equal(b.writes.length, 1);
 const [pair, ...attrs] = b.writes[0].split('; ');
 assert.deepEqual(JSON.parse(decodeURIComponent(pair.slice('ex_consent='.length))), saved);
 assert.ok(attrs.includes(`expires=${new Date(saved.expirationTime).toUTCString()}`));
 assert.ok(attrs.includes('Domain=.example.org'));
});

test('decision is saved for later restore whenever consent is reported or changed', () => {
 const b = browser();
 const d = decide(b, []);
 const saved = cookie(['necessary']);
 consent(b).options().onConsent?.({ cookie: saved } as never);
 assert.deepEqual(JSON.parse(b.store.get('ex_cc_v2')!), saved);
 d.first(['necessary', 'analytics']);
 d.give(['necessary'], ['analytics']);
 assert.equal(JSON.parse(b.store.get('ex_cc_v2')!).categories.length, 1);
});

test('without cookie.storageKey the decision stays in the cookie only', () => {
 const b = browser({ stored: JSON.stringify(cookie(['analytics'])) });
 const before = b.store.get('ex_cc_v2');
 const site = { cookie: { name: 'ex_consent', domain: 'example.org' } };
 consent(b, site).restore();
 consent(b, site).options().onConsent?.({ cookie: cookie(['necessary']) } as never);
 assert.equal(b.writes.length, 0);
 assert.equal(b.store.size, 1);
 assert.equal(b.store.get('ex_cc_v2'), before);
});

test('expired, legacy or present decisions are not restored', () => {
 for (const stored of [JSON.stringify(cookie(['analytics'], { expirationTime: Date.now() - 1 })), JSON.stringify(['analytics']), 'broken']) {
  const b = browser({ stored });
  consent(b).restore();
  assert.equal(b.writes.length, 0, stored);
  assert.equal(b.store.size, 0, stored);
 }
 const present = browser({ stored: JSON.stringify(cookie(['analytics'])), cookie: 'ex_consent=x' });
 consent(present).restore();
 assert.equal(present.writes.length, 0);
});

test('a decision of another revision is restored unchanged, so the library asks again', () => {
 const saved = cookie(['necessary'], { revision: 1 });
 const b = browser({ stored: JSON.stringify(saved) });
 const site = consent(b, { revision: 4 });
 site.restore();
 assert.equal(JSON.parse(decodeURIComponent(b.writes[0].split('; ')[0].slice('ex_consent='.length))).revision, 1);
 assert.notEqual(site.options().revision, 1);
});

/** Two hosts under one cookie domain: the cookie is common, localStorage is each host's own. */
const pair = (extra: SiteConsentConfig = {}) => {
 const stored: Record<string, string | undefined> = {};
 const jar = { cookie: '' };
 /** One page view; `answer` is what the visitor chooses in the banner or its settings. */
 const visit = (host: string, answer?: string[]) => {
  const b = browser({ host, cookie: jar.cookie, stored: stored[host] });
  const site = consent(b, extra);
  site.start();
  site.restore();
  jar.cookie = b.writes.at(-1)?.split('; ')[0] ?? jar.cookie;
  const asked = !jar.cookie;
  if (answer) jar.cookie = `ex_consent=${encodeURIComponent(JSON.stringify(cookie(answer)))}`;
  if (jar.cookie) site.options().onConsent?.({ cookie: JSON.parse(decodeURIComponent(jar.cookie.slice('ex_consent='.length))) } as never);
  stored[host] = b.store.get('ex_cc_v2');
  return { asked, measured: b.loaded().length > 0 };
 };
 return { jar, stored, visit };
};
const [A, B] = ['www.example.org', 'shop.example.org'];
const YES = ['necessary', 'analytics'];
const NO = ['necessary'];

for (const accepted of [YES, ['necessary', 'marketing']]) {
 test(`a later refusal on another host is not overridden by the stored ${accepted[1]} consent`, () => {
  const { jar, stored, visit } = pair();
  visit(A, accepted);
  visit(B, NO);
  jar.cookie = '';
  assert.deepEqual(visit(A), { asked: true, measured: false });
  assert.equal(stored[A], undefined);
 });
}

test('a stored refusal comes back without a question, whatever was accepted elsewhere later', () => {
 const { jar, visit } = pair();
 visit(B, NO);
 visit(A, YES);
 jar.cookie = '';
 assert.deepEqual(visit(B), { asked: false, measured: false });
});

test('after the cookie is gone another host asks, and its answer holds for both', () => {
 const { jar, visit } = pair();
 visit(A, YES);
 jar.cookie = '';
 assert.deepEqual(visit(B, NO), { asked: true, measured: false });
 assert.deepEqual(visit(A), { asked: false, measured: false });
});

test('a single site without cookie.domain restores a consent without a question', () => {
 const { jar, visit } = pair({ cookie: { name: 'ex_consent', storageKey: 'ex_cc_v2' } });
 visit(A, YES);
 jar.cookie = '';
 assert.deepEqual(visit(A), { asked: false, measured: true });
});

test('library options keep revision, opt-in categories, document language and the brand cookie', () => {
 const b = browser({ lang: 'pl-PL', host: 'preview.other.test' });
 const options = consent(b, { revision: 3 }).options();
 assert.equal(Math.floor(options.revision! / 10), 1 + 3);
 assert.equal(options.language?.default, 'pl');
 assert.equal(options.cookie?.name, 'ex_consent');
 assert.equal(options.cookie?.domain, 'preview.other.test');
 assert.equal(options.categories?.analytics?.enabled, false);
 assert.equal(options.categories?.marketing?.enabled, false);
 assert.deepEqual(options.categories?.necessary, { enabled: true, readOnly: true });
 assert.equal(options.onFirstConsent, undefined);
 assert.equal(consent(browser({ lang: 'de' })).options().language?.default, 'pl');
});

const FORGET = { forgetPath: '/_c/forget' };
const settled = () => new Promise((resolve) => setImmediate(resolve));
/** One page view: a stored decision is reported on load; `first` is the visitor's first answer. */
const view = (b: ReturnType<typeof browser>, extra: SiteConsentConfig = FORGET) => {
 const site = consent(b, extra);
 site.start();
 const options = site.options();
 return {
  stored: (categories: string[]) => options.onConsent?.({ cookie: cookie(categories) } as never),
  first: (categories: string[]) => { options.onFirstConsent?.({ cookie: cookie(categories) } as never); options.onConsent?.({ cookie: cookie(categories) } as never); },
  change: (categories: string[], changedCategories: string[]) => options.onChange?.({ cookie: cookie(categories), changedCategories } as never),
 };
};
const urls = (b: ReturnType<typeof browser>) => b.sent.map((request) => request.url);
const owes = (b: ReturnType<typeof browser>) => b.store.has('ex_consent_forget');

test('a first refusal asks the server to expire the cookies of the refused categories, before any tag', async () => {
 for (const [accepted, query] of [[['necessary'], 'analytics&marketing'], [['necessary', 'analytics'], 'marketing'], [['necessary', 'marketing'], 'analytics']] as const) {
  const b = browser();
  view(b).first([...accepted]);
  await settled();
  assert.deepEqual(urls(b), [`/_c/forget?${query}`]);
  assert.deepEqual([b.sent[0].method, b.sent[0].keepalive], ['POST', true]);
  assert.ok(b.appended.slice(0, b.sent[0].scripts).every((e) => !/googletagmanager/.test(e.src ?? '')), 'sent before the container is requested');
  assert.equal(owes(b), false);
 }
});

test('accepting everything, and a later page view of someone who refused, send nothing', async () => {
 const accepted = browser();
 view(accepted).first(['necessary', 'analytics', 'marketing']);
 const refused = browser();
 view(refused).stored(['necessary']);
 await settled();
 assert.deepEqual([urls(accepted), urls(refused), owes(accepted)], [[], [], false]);
});

test('a withdrawal while tags run sends nothing from that page; the fresh page does', async () => {
 const b = browser();
 const page = view(b);
 page.first(['necessary', 'analytics', 'marketing']);
 page.change(['necessary'], ['analytics', 'marketing']);
 await settled();
 assert.deepEqual([urls(b), owes(b), b.reloads.length], [[], true, 1]);
 const fresh = browser({ owed: true });
 view(fresh).stored(['necessary']);
 await settled();
 assert.deepEqual([urls(fresh), owes(fresh)], [['/_c/forget?analytics&marketing'], false]);
});

test('a category added while tags run owes nothing', () => {
 const b = browser();
 const page = view(b);
 page.first(['necessary', 'analytics']);
 b.store.delete('ex_consent_forget');
 page.change(['necessary', 'analytics', 'marketing'], ['marketing']);
 assert.equal(owes(b), false);
});

test('a request that fails is made again on the next page view', async () => {
 for (const answer of [0, 404, 200]) {
  const b = browser({ owed: true, answer });
  view(b).stored(['necessary']);
  await settled();
  assert.deepEqual([b.sent.length, owes(b)], [1, true], String(answer));
 }
});

test('without the path from the Worker nothing is sent or remembered', async () => {
 const b = browser();
 const page = view(b, {});
 page.first(['necessary', 'analytics']);
 page.change(['necessary'], ['analytics']);
 await settled();
 assert.deepEqual([urls(b), owes(b)], [[], false]);
});

type BeforeSend = (type: string, payload: unknown) => any;
/** The function Umami calls before it sends: found the way Umami finds it, by the name in `data-before-send`. */
const beforeSend = () => {
 const b = browser();
 consent(b).start();
 const name = b.appended[0].dataset.beforeSend;
 return (b.window as unknown as Record<string, BeforeSend>)[name];
};

test('Umami gets the address and the referrer without sign-in parameters', () => {
 const send = beforeSend();
 for (const [from, to] of [
  ['https://app.example.org/#access_token=aaa&refresh_token=bbb&type=recovery', 'https://app.example.org/#type=recovery'],
  ['/?access_token=aaa', '/'],
  ['/a?utm_source=x&id_token=aaa&utm_medium=%20y#waitlist', '/a?utm_source=x&utm_medium=%20y#waitlist'],
  ['/a?Token_Hash=aaa#waitlist', '/a#waitlist'],
  ['/a?provider_token=aaa&utm=1', '/a?utm=1'],
  ['/a?token=aaa&', '/a'],
  ['/#/login?access_token=aaa', '/#/login'],
  ['/?x=1#provider_refresh_token=aaa', '/?x=1'],
  ['/cb?code=aaa&state=bbb&iss=c', '/cb?state=bbb&iss=c'],
  ['/cb?state=bbb#code=aaa', '/cb?state=bbb'],
 ]) assert.deepEqual(send('event', { url: from, referrer: from, title: 't' }), { url: to, referrer: to, title: 't' }, from);
});

test('the address stays as it is when it holds no sign-in parameter', () => {
 const send = beforeSend();
 for (const url of ['/shop?code=SAVE10&utm_source=a+b#waitlist', '/?mytoken=1&token_type=bearer&tokens=2', '/#token', '/docs/access_token=1', '/?&a=1&&b#', '']) {
  assert.deepEqual(send('event', { url, referrer: url }), { url, referrer: url });
 }
 assert.deepEqual(send('identify', { id: 'u' }), { id: 'u' });
 assert.deepEqual(send('event', { url: 7, referrer: null }), { url: 7, referrer: null });
 assert.equal(send('event', undefined), undefined);
});

/** A page whose address holds a sign-in parameter until the application removes it. */
const arriving = () => {
 const b = browser();
 b.window.location.href = 'https://www.example.org/#access_token=aaa';
 return b;
};
const tick = (b: ReturnType<typeof browser>) => {
 for (const timer of b.pending()) { timer.cleared = true; timer.fn(); }
};

test('GTM waits until the sign-in parameter is gone from the address and starts once', () => {
 const b = arriving();
 const d = decide(b, []);
 d.first(['necessary', 'analytics']);
 d.give(['necessary', 'analytics', 'marketing'], ['marketing']);
 assert.deepEqual(b.pending().map((t) => t.ms), [500], 'one wait, also after a second decision');
 tick(b);
 assert.equal(b.loaded().length, 0);
 assert.equal((b.window as { visitorPrefsGtm?: boolean }).visitorPrefsGtm, undefined);
 assert.deepEqual(b.signals, []);
 assert.equal(b.window.dataLayer.some((e) => (e as { event?: string }).event === 'gtm.js'), false);
 assert.equal(b.window.location.href, 'https://www.example.org/#access_token=aaa', 'the address is the application\'s to change');
 assert.equal(b.reloads.length, 0);
 b.window.location.href = 'https://www.example.org/';
 tick(b);
 assert.equal(b.loaded().length, 1);
 assert.equal(b.signals.length, 1);
 assert.equal(b.pending().length, 0);
});

test('a withdrawal while GTM waits keeps it away', () => {
 const b = arriving();
 const d = decide(b, []);
 d.first(['necessary', 'analytics']);
 d.give(['necessary'], ['analytics']);
 assert.equal(b.pending().length, 0);
 b.window.location.href = 'https://www.example.org/';
 tick(b);
 assert.equal(b.loaded().length, 0);
 d.give(['necessary', 'analytics'], ['analytics']);
 assert.equal(b.loaded().length, 1, 'consent given again starts it');
});

test('the tags see the previous address without sign-in parameters', () => {
 const previous = 'https://www.example.org/?token_hash=aaa&utm=1';
 const from = (referrer: string, override: PropertyDescriptor = {}) => {
  const b = browser();
  Object.defineProperty(b.window.document, 'referrer', { value: referrer, configurable: true, ...override });
  const d = decide(b, []);
  return { b, d, referrer: () => b.window.document.referrer };
 };
 const signedIn = from(previous);
 signedIn.d.first(['necessary']);
 assert.equal(signedIn.referrer(), previous, 'left alone while no tag runs');
 signedIn.d.give(['necessary', 'analytics'], ['analytics']);
 assert.equal(signedIn.referrer(), 'https://www.example.org/?utm=1');
 assert.equal(signedIn.b.loaded().length, 1, 'without a wait, so the page view counts');

 const clean = from('https://www.example.org/?utm=1');
 const before = Object.getOwnPropertyDescriptor(clean.b.window.document, 'referrer');
 clean.d.first(['necessary', 'analytics']);
 assert.deepEqual(Object.getOwnPropertyDescriptor(clean.b.window.document, 'referrer'), before);

 const locked = from(previous, { configurable: false });
 locked.d.first(['necessary', 'analytics']);
 assert.equal(locked.b.loaded().length, 0, 'no GTM when the address cannot be covered');
 assert.deepEqual(locked.b.signals, []);
});

test('a sign-in parameter with an encoded name is removed too', () => {
 const send = beforeSend();
 for (const [url, clean] of [
  ['/cb?%74oken_hash=a&utm=1', '/cb?utm=1'],
  ['#/login?AccEss%5FtoKEN=a', '#/login'],
  ['?code=a&st%61te=ok', '?st%61te=ok'],
  ['?%ZZ=x&to%ken=y&to%6ben=a&%75tm=a+b%20%2f', '?%ZZ=x&to%ken=y&%75tm=a+b%20%2f'],
 ]) assert.deepEqual(send('event', { url, referrer: url }), { url: clean, referrer: clean }, url);
});

test('a value with ? or # goes as a whole and state in the path does not count', () => {
 const send = beforeSend();
 for (const [url, clean] of [
  ['/?access_token=A?B&utm=1', '/?utm=1'],
  ['/#access_token=A#B&x=3', '/#x=3'],
  ['/#access_token=A?B&x=3', '/#x=3'],
  ['/a&state=IL?code=SAVE10', '/a&state=IL?code=SAVE10'],
  ['/?a=b&token=x&', '/?a=b'],
  ['/#?token=x', '/#'],
  ['/#/a&state=IL?code=SAVE10', '/#/a&state=IL?code=SAVE10'],
  ['/?code=a#/login?state=b&token=c?d#e', '/#/login?state=b'],
  ['/?next=a?token=b#x=y#state=z&code=SAVE10', '/?next=a#x=y#state=z'],
 ]) assert.equal(send('event', { url }).url, clean, url);
});

test('a sign-in parameter after a route in the fragment is removed', () => {
 const send = beforeSend();
 const cases = [
  ['/#/callback#access_token=KEY&x=1', '/#/callback#x=1'],
  ['/#/#access_token=KEY', '/#/'],
  ['/#/a&access_token=KEY', '/#/a'],
  ['/#/access_token=KEY', '/#/'],
  ['/#/callback#%74oken_hash=A?B#C&x=%20', '/#/callback#x=%20'],
  ['/#/a&access_token=A#B&x=1', '/#/a&x=1'],
  ['/#/access_token=A?B', '/#/'],
  ['/?state=ok#/callback#code=KEY', '/?state=ok#/callback'],
  ['/?state=ok#/code=A?B', '/?state=ok#/'],
  ['/#/a&code=A#B&state=ok', '/#/a&state=ok'],
  ['/#/callback#code=SAVE10', '/#/callback#code=SAVE10'],
  ['/#/a&state=IL?token=KEY', '/#/a&state=IL'],
  ['/#/callback#step?token=KEY', '/#/callback#step'],
  ['/#/r', '/#/r'],
  ['/a?x=1#/r', '/a?x=1#/r'],
  ['/#', '/#'],
  ['/?', '/?'],
  ['/docs/access_token=1', '/docs/access_token=1'],
 ];
 assert.deepEqual(cases.map(([url]) => send('event', { url, referrer: url })),
  cases.map(([, clean]) => ({ url: clean, referrer: clean })));
});

test('a sign-in parameter in a second parameter list is removed', () => {
 const send = beforeSend();
 const cases = [
  ['/#/callback?next=a#access_token=KEY', '/#/callback?next=a'],
  ['/#a=1#access_token=KEY', '/#a=1'],
  ['/#/a?x=1&y=2#state=s&code=KEY', '/#/a?x=1&y=2#state=s'],
  ['/#/a&state=s#code=KEY', '/#/a&state=s'],
  ['/#/a&state=s&code=KEY?more', '/#/a&state=s'],
  ['/?code=KEY#/a&state=s?token=KEY', '/#/a&state=s'],
  ['/?code=KEY#/state=s?x=1', '/#/state=s?x=1'],
  ['/#/callback?x=1#%74oken=A?B#C&y=%2f', '/#/callback?x=1#y=%2f'],
  ['/?token=KEY#section', '/#section'],
 ];
 assert.deepEqual(cases.map(([url]) => send('event', { url, referrer: url })),
  cases.map(([, clean]) => ({ url: clean, referrer: clean })));
});

test('a sign-in parameter that appears while the container is fetched holds the start back', () => {
 for (const answer of ['onload', 'onerror'] as const) {
  for (const withdraw of [false, true]) {
   const b = arriving();
   const d = decide(b, [], [], { gtmPath: '/gw/' });
   d.first(YES);
   b.window.location.href = 'https://www.example.org/';
   tick(b);
   const preload = b.appended.find((e) => e.rel === 'preload')!;
   b.window.location.href += '#access%5ftoken=example';
   preload[answer]?.();
   assert.deepEqual(b.loaded(), [], answer);
   assert.deepEqual(b.signals, []);
   assert.equal((b.window as { visitorPrefsGtm?: boolean }).visitorPrefsGtm, undefined);
   assert.deepEqual(b.pending().map((t) => t.ms), [500]);
   if (withdraw) d.give(NO, ['analytics']);
   else d.first(YES);
   b.window.location.href = 'https://www.example.org/';
   tick(b);
   assert.deepEqual(b.loaded().map((e) => e.src), withdraw ? [] : [answer === 'onload' ? preload.href : GOOGLE]);
   assert.equal(b.signals.length, withdraw ? 0 : 1);
   assert.equal(b.reloads.length, 0);
   assert.equal(b.pending().length, 0);
  }
 }
});

test('after a partial withdrawal while GTM waits the queue holds only the last decision', () => {
 for (const gateway of [false, true]) {
  const b = gateway ? browser() : arriving();
  const d = decide(b, [], [], gateway ? { gtmPath: '/gw/' } : {});
  d.first([...YES, 'marketing']);
  const own = { event: 'page_event' };
  b.window.dataLayer.push(own);
  if (gateway) {
   b.window.location.href += '?token=example';
   b.appended.find((e) => e.rel === 'preload')!.onload?.();
  }
  d.give(YES, ['marketing']);
  b.window.location.href = 'https://www.example.org/';
  tick(b);
  assert.equal(b.loaded().length, 1);
  assert.equal(b.reloads.length, 0);
  assert.equal(b.updates().length, 1);
  assert.equal(b.updates()[0].ad_storage, 'denied');
  assert.equal(b.updates()[0].analytics_storage, 'granted');
  assert.deepEqual(b.events(), [{ event: 'cookieconsent_change', cookie_categories: YES, source_brand: 'example' }]);
  assert.ok(b.window.dataLayer.includes(own));
  assert.deepEqual(b.window.dataLayer.slice(-3).map((e: any) => e.event ?? e[1]), ['update', 'cookieconsent_change', 'gtm.js']);
 }
});

test('withdrawal during a preload prevents both the gateway and the fallback from starting', () => {
 for (const answer of ['onload', 'onerror'] as const) {
  const b = browser();
  const d = decide(b, [], [], { gtmPath: '/gw/' });
  d.first(YES);
  const preload = b.appended.find((e) => e.rel === 'preload')!;
  d.give(NO, ['analytics']);
  assert.deepEqual(b.pending(), []);
  preload[answer]?.();
  tick(b);
  assert.deepEqual(b.loaded(), []);
  assert.deepEqual(b.signals, []);
  assert.equal(b.reloads.length, 0);
 }
});

test('a late Google fallback checks the address again without repeating the start signal', () => {
 const b = browser();
 const d = decide(b, [], [], { gtmPath: '/gw/' });
 d.first(YES);
 b.appended.find((e) => e.rel === 'preload')!.onload?.();
 b.window.location.href += '?token=example';
 b.loaded()[0].onerror?.();
 assert.equal(b.loaded().length, 1);
 b.window.location.href = 'https://www.example.org/';
 tick(b);
 assert.deepEqual(b.loaded().map((e) => e.src), ['/gw/?id=GTM-TEST123', GOOGLE]);
 assert.equal(b.signals.length, 1);
});

test('without an address wait the queue retains the refusal and the later acceptance in order', () => {
 const b = browser();
 const d = decide(b, []);
 d.first(NO);
 d.give(YES, ['analytics']);
 assert.deepEqual(b.window.dataLayer.map((e: any) => e.event ?? e[1] ?? e.source_brand),
  ['default', 'example', 'update', 'cookieconsent_change', 'update', 'cookieconsent_change', 'gtm.js']);
});
