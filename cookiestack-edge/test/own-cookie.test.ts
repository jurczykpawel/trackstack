import { describe, expect, it } from 'vitest';
import { resolveSite, type SiteConsentConfig } from '../../packages/site-consent/src/config';
import { withSettings } from '../src/compose';
import { loadInstance } from '../scripts/instance';

const client = loadInstance(new URL('../../test/fixtures/client', import.meta.url).pathname);
const entry = (host: string) => client.entries.find((found) => found.host === host)!;
type Cookie = { name: string; value: string; domain: string };

/**
 * Runs the served file of `host` on a stand-in page and returns the settings the module reads. `jar` is the browser's cookies,
 * oldest first, which is the order `document.cookie` lists them in; `domain` is the Domain attribute.
 */
function serve(host: string, { jar = [], stored }: { jar?: Cookie[]; stored?: string } = {}) {
  const { settings, hosts } = entry(host);
  const head: { id: string; textContent: string; remove(): void }[] = [];
  const visible = () => jar.filter(({ domain }) => host === domain || host.endsWith(`.${domain}`));
  const document = {
    createElement: () => ({ id: '', textContent: '', remove() { head.splice(head.indexOf(this), 1); } }),
    head: { prepend: (node: (typeof head)[number]) => head.unshift(node) },
    getElementById: (id: string) => head.find((node) => node.id === id),
    get cookie() { return visible().map(({ name, value }) => `${name}=${value}`).join('; '); },
    set cookie(line: string) {
      const [pair, ...attributes] = line.split(/;\s*/);
      const [name, value] = [pair!.slice(0, pair!.indexOf('=')), pair!.slice(pair!.indexOf('=') + 1)];
      const given = Object.fromEntries(attributes.map((attribute) => attribute.split('=')));
      const at = jar.findIndex((cookie) => cookie.name === name && cookie.domain === (given.Domain ?? host));
      if (given.Expires && Date.parse(given.Expires) < Date.now()) { if (at >= 0) jar.splice(at, 1); }
      else if (at >= 0) jar[at]!.value = value;
      else jar.push({ name, value, domain: given.Domain ?? host });
    },
  };
  let seen!: SiteConsentConfig;
  const code = 'report(JSON.parse(document.getElementById("visitor-prefs-config").textContent));';
  new Function('document', 'location', 'localStorage', 'report', withSettings(code, settings, hosts, true))(document, { hostname: host, protocol: 'https:', search: '' }, { getItem: (key: string) => (key === 'example_cc_v1' ? (stored ?? null) : null) }, (value: SiteConsentConfig) => { seen = value; });
  return seen;
}

it('a host without its own Umami site shares the decision, container and revision of its group', () => {
  const [shop, site] = ['shop.example.org', 'example.org'].map((host) => resolveSite(serve(host)));
  expect(shop).toEqual({ ...site, umami: undefined, gtmPath: undefined });
  expect(site!.umami).toBeDefined();
});

describe('a example_consent cookie that shop or www kept for itself', () => {
  const decision = (...categories: string[]) => encodeURIComponent(JSON.stringify({ categories, expirationTime: Date.now() + 1e9 }));
  const all = decision('necessary', 'analytics', 'marketing');
  const none = decision('necessary');
  const own = (value: string, host = 'shop.example.org') => ({ name: 'example_consent', value, domain: host });
  const shared = (value: string) => ({ name: 'example_consent', value, domain: 'example.org' });
  /** What the module reads on `host` after its file ran: the categories of the oldest cookie it sees. */
  const read = (host: string, jar: Cookie[]) => {
    serve(host, { jar });
    const found = jar.find(({ domain }) => host === domain || host.endsWith(`.${domain}`));
    return found && JSON.parse(decodeURIComponent(found.value)).categories;
  };

  it.each(['shop.example.org', 'www.example.org'])('never measures someone who refused, on %s with both cookies', (host) => {
    for (const jar of [[own(none, host), shared(all)], [own(all, host), shared(none)], [shared(all), own(none, host)], [shared(none), own(all, host)]]) {
      expect(read(host, jar)).toEqual(['necessary']);
      expect(jar).toHaveLength(1);
      expect(read('example.org', jar)).toEqual(['necessary']);
    }
  });

  it('keeps the common part of two different choices', () => {
    expect(read('shop.example.org', [own(decision('necessary', 'analytics')), shared(all)])).toEqual(['necessary', 'analytics']);
  });

  it('shares a refusal known to shop only, so it is not asked again anywhere', () => {
    const jar = [own(none)];
    expect(read('shop.example.org', jar)).toEqual(['necessary']);
    expect(jar).toEqual([shared(none)]);
  });

  it('leaves an acceptance known to shop only on shop, and applies a refusal made after it', () => {
    const jar = [own(all)];
    expect(read('shop.example.org', jar)).toHaveLength(3);
    expect(jar).toEqual([own(all)]);
    jar.push(shared(none)); // the module writes under the shared domain now; the old cookie is still the older one
    expect(read('shop.example.org', jar)).toEqual(['necessary']);
    expect(jar).toEqual([shared(none)]);
  });

  it('asks on shop again once its cookie has expired, whatever localStorage holds', () => {
    const jar: Cookie[] = [];
    serve('shop.example.org', { jar, stored: JSON.stringify({ categories: ['necessary', 'analytics'], consentId: 'x', expirationTime: Date.now() + 1e9 }) });
    expect(jar).toEqual([]);
  });

  it('leaves a shared decision, and a browser without any, as they are', () => {
    const jar = [shared(all)];
    read('shop.example.org', jar);
    expect(jar).toEqual([shared(all)]);
    const empty: Cookie[] = [];
    read('shop.example.org', empty);
    expect(empty).toEqual([]);
  });
});
