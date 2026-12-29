import { describe, expect, it } from 'vitest';
import { withSettings } from '../src/compose';
import { createHandler } from '../src/handler';

const code = '"use strict";(()=>{report(JSON.parse(document.getElementById("visitor-prefs-config").textContent))})();';
const settings = {
  gtmId: 'GTM-AAA', gtmPath: '/p/', umami: { websiteId: 'id' }, sgtmOrigins: ['https://t.example.org'], tools: ['ga4'], revision: 2,
  cookie: { name: 'a_consent', days: 365, domain: 'example.org', storageKey: 'a_cc' }, policyHref: 'https://example.org/p', note: '</script>',
};
const HOSTS = ['example.org', 'shop.example.org'];

/** Runs a served file on a stand-in page; `block` is the page's own settings block. */
function run({ host = 'example.org', search = '', block = undefined as string | undefined } = {}) {
  const head: { id: string; textContent: string; remove(): void }[] = block === undefined ? [] : [{ id: 'visitor-prefs-config', textContent: block, remove() {} }];
  const document = {
    createElement: () => ({ id: '', textContent: '', remove() { head.splice(head.indexOf(this), 1); } }),
    head: { prepend: (node: (typeof head)[number]) => head.unshift(node) },
    getElementById: (id: string) => head.find((node) => node.id === id),
  };
  let seen: any;
  new Function('document', 'location', 'report', withSettings(code, settings, HOSTS))(document, { hostname: host, search }, (value: unknown) => { seen = value; });
  return { seen, left: head.length };
}

describe('the ready file', () => {
  it('gives the module its settings on the hosts of its group and leaves no block behind', () => {
    expect(run()).toEqual({ seen: settings, left: 0 });
    expect(run({ host: 'shop.example.org' }).seen).toEqual(settings);
  });

  it('lets a page block change lang and policyHref only', () => {
    const block = JSON.stringify({ lang: 'en', policyHref: '/en/privacy', cookie: { name: 'a_consent' }, sgtmOrigins: [], gtmId: 'GTM-OTHER', revision: 9 });
    expect(run({ block })).toEqual({ seen: { ...settings, lang: 'en', policyHref: '/en/privacy' }, left: 1 });
  });

  it.each(['not json', 'null', '{"lang":5,"policyHref":{}}', '{"lang":"","policyHref":""}'])('ignores a page block such as %s', (block) => {
    expect(run({ block }).seen).toEqual(settings);
  });

  it('stays silent on any other host', () => {
    for (const host of ['localhost', 'preview.pages.dev', 'app.example.org']) expect(run({ host }).seen, host).toBeUndefined();
  });

  it('shows the banner on a preview when asked, without measurement and without touching the real decision', () => {
    const { seen } = run({ host: 'preview.pages.dev', search: '?consent-preview' });
    expect(seen).toEqual({ ...settings, gtmId: 'GTM-PREVIEW', gtmPath: undefined, umami: undefined, cookie: { name: 'a_consent_preview' } });
    expect(seen).not.toHaveProperty('umami');
  });

  it('leaves a file without settings as it is', () => {
    expect(withSettings(code)).toBe(code);
  });

  it('gives a new ETag when the settings change', async () => {
    const etag = async (revision: number) => {
      const own = createHandler({ entries: [{ host: 'a.test', zone: 'a.test', version: '1.0.0', settings: { revision }, hosts: ['a.test'] }], files: { '1.0.0': code } });
      return ((await own.fetch!(new Request('https://a.test/_c/consent.js') as never, {} as never, { passThroughOnException() {} } as never)) as Response).headers.get('etag');
    };
    expect(await etag(1)).not.toBe(await etag(2));
    expect(await etag(1)).toBe(await etag(1));
  });

  it('names the path that forgets server cookies only when the Worker serves it', async () => {
    expect(withSettings(code, settings, HOSTS)).not.toContain('forgetPath');
    const worker = createHandler({ entries: [{ host: 'example.org', zone: 'example.org', version: '1.0.0', settings, hosts: HOSTS }], files: { '1.0.0': code } });
    const served = await ((await worker.fetch!(new Request('https://example.org/_c/consent.js') as never, {} as never, { passThroughOnException() {} } as never)) as Response).text();
    expect(served).toBe(withSettings(code, settings, HOSTS, false, '/_c/forget'));
    expect(served).toContain('"forgetPath":"/_c/forget"');
  });
});
