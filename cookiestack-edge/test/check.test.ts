import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { build, deploy, loadInstance } from '../scripts/instance';

const example = new URL('../../test/fixtures/client/', import.meta.url).pathname;
type Json = Record<string, any>;

const copy = () => {
  const dir = mkdtempSync(join(tmpdir(), 'broken-'));
  cpSync(example, dir, { recursive: true, filter: (path) => !path.endsWith('/dist') });
  return dir;
};

/** The example client with one change in instance.json and its brand file. */
function broken(change: (brand: Json, instance: Json) => void, dir = copy()) {
  const read = (name: string) => JSON.parse(readFileSync(join(dir, name), 'utf8')) as Json;
  const [brand, instance] = [read('brands/example.json'), read('instance.json')];
  change(brand, instance);
  writeFileSync(join(dir, 'brands/example.json'), JSON.stringify(brand));
  writeFileSync(join(dir, 'instance.json'), JSON.stringify(instance));
  return () => loadInstance(dir);
}

describe('check', () => {
  it.each<[string, (brand: Json, instance: Json) => void, RegExp]>([
    ['a host in two groups', (b) => b.groups[1].sites[0].hosts.push('shop.example.org'), /shop\.example\.org.*twice/],
    ['one cookie name in two groups under one domain', (b) => (b.groups[1].consent.cookie.name = b.groups[0].consent.cookie.name), /cookie example_consent/],
    ['two groups with one id, which would hide a shared cookie', (b) => { b.groups[1].id = b.groups[0].id; b.groups[1].consent.cookie.name = b.groups[0].consent.cookie.name; }, /site-and-shop.*twice/],
    ['a relative link in a group with several hosts', (b) => (b.groups[0].consent.translations.en.consentModal.footer = '<a href="/privacy">p</a>'), /relative/],
    ['a relative policy link in a group with several hosts', (b) => (b.groups[0].consent.policyHref = '/privacy'), /relative/],
    ['tools without a measurement server', (_b, i) => delete i.sgtmOrigins, /sgtmOrigins/],
    ['Umami without its script address', (_b, i) => delete i.umamiSrc, /umami/i],
    ['an unquoted relative link', (b) => (b.groups[0].consent.translations.en.consentModal.footer = '<a href=/privacy>p</a>'), /relative/],
    ['a relative link with spaces around =', (b) => (b.groups[0].consent.translations.en.consentModal.footer = '<a href = "/privacy">p</a>'), /relative/],
    ['a relative link in capitals', (b) => (b.groups[0].consent.translations.en.consentModal.footer = '<a HREF="/privacy">p</a>'), /relative/],
    ['an empty cookie name', (b) => (b.groups[0].consent.cookie.name = ''), /cookie\.name/],
    ['tools without a container', (b) => delete b.groups[1].sites[0].gtmId, /app\.example\.org.*gtmId/],
    ['tools with the placeholder container', (b) => (b.groups[1].sites[0].gtmId = 'GTM-XXXXXXX'), /gtmId/],
    ['a group across registrable domains', (b) => b.groups[0].sites[0].hosts.push('example.com'), /several registrable domains/],
    ['a host outside cookie.domain', (b) => (b.groups[0].consent.cookie.domain = 'www.example.org'), /shop\.example\.org is outside cookie\.domain/],
    ['several hosts without cookie.domain', (b) => delete b.groups[0].consent.cookie.domain, /cookie\.domain: several hosts/],
    ['a former host cookie without cookie.domain', (b) => (b.groups[1].sites[0].ownCookieBefore = true), /ownCookieBefore/],
    ['a tool the module does not know', (b) => (b.groups[0].consent.tools = ['nope']), /tools: only ga4, meta-pixel, tiktok-pixel\s+→ at groups\[0\]\.consent\.tools\[0\]/],
    ['a banner without a privacy link', (b) => delete b.groups[1].consent.policyHref, /policyHref/],
    ['a mistyped field', (b) => (b.groups[0].consent.revison = 2), /revison/],
    ['a mistyped tracking field', (b) => (b.tracking[0].blok = []), /tracking\[0\][\s\S]*blok/],
    ['one source_brand twice', (b) => (b.tracking[1].source_brand = b.tracking[0].source_brand), /used twice/],
    ['a brand file without groups and without tracking', (b) => { b.groups = []; delete b.tracking; }, /neither groups nor tracking/],
    ['two containers on one gateway path', (b) => (b.groups[0].sites[1] = { hosts: ['shop.example.org'], gtmId: 'GTM-BBB222', gtmPath: '/x1y2/' }), /example\.org\/x1y2\/: GTM-AAA111 and GTM-BBB222/],
    ['a gateway path without a container', (b) => delete b.groups[0].sites[0].gtmId, /gtmPath: needs gtmId/],
    ['a module version that is not stored', (_b, i) => (i.moduleVersion = '9.9.9'), /9\.9\.9/],
  ])('rejects %s', (_name, change, message) => {
    expect(broken(change)).toThrow(message);
  });

  it('accepts an explicit empty server list, and a relative link for a single host', () => {
    expect(broken((b, i) => { delete i.sgtmOrigins; for (const group of b.groups) group.consent.sgtmOrigins = []; })).not.toThrow();
    expect(broken((b) => (b.groups[1].consent.policyHref = '/privacy'))).not.toThrow();
    expect(broken((b) => (b.groups[0].consent.translations.en.consentModal.footer = '<a href = "https://example.org/p">p</a> <a HREF=mailto:a@example.org>m</a>'))).not.toThrow();
  });

  it('accepts a brand that is only tracked, and warns about a container nobody tracks', () => {
    expect(broken((b) => (b.groups = []))().entries).toEqual([]);
    expect(broken(() => {})().warnings).toEqual([]);
    expect(broken((b) => b.tracking.pop())().warnings).toEqual([expect.stringMatching(/GTM-CCC333.*tracking/)]);
  });

  it('accepts a www pair without cookie.domain', () => {
    expect(broken((b) => { delete b.groups[0].consent.cookie.domain; b.groups[0].sites.pop(); })).not.toThrow();
  });

  it('builds an instance reached through a link, with an import the bundler can follow', () => {
    const real = join(mkdtempSync(join(tmpdir(), 'real-')), 'deeper/down/instance');
    cpSync(copy(), real, { recursive: true });
    const link = join(mkdtempSync(join(tmpdir(), 'link-')), 'instance');
    symlinkSync(real, link);
    build(loadInstance(link));
    const [, path] = readFileSync(join(link, 'dist/worker.ts'), 'utf8').match(/from '(.+?)\/handler\.ts'/)!;
    expect(existsSync(resolve(realpathSync(join(link, 'dist')), path!, 'handler.ts'))).toBe(true);
  });
});

describe('who was asked', () => {
  type Change = (brand: Json) => void;
  /** Deploys the example client after each of the changes in turn. */
  const deployed = async (...changes: Change[]) => {
    const dir = copy();
    for (const change of [() => {}, ...changes]) await deploy(broken(change, dir)(), async () => {});
    return dir;
  };
  const addBlog: Change = (b) => b.groups[0].sites[0].hosts.push('blog.example.org');
  const removeShop: Change = (b) => b.groups[0].sites.pop();
  const merge: Change = (b) => b.groups[0].sites.push(...b.groups.pop().sites);
  const rename: Change = (b) => (b.groups[0].consent.cookie.name = 'renamed_consent');
  const revision = (value: number): Change => (b) => (b.groups[0].consent.revision = value);
  const tools = (...value: string[]): Change => (b) => (b.groups[0].consent.tools = value);
  const all = (...changes: Change[]): Change => (b) => changes.forEach((change) => change(b));

  it.each<[string, Change[], Change, RegExp]>([
    ['a new host', [], addBlog, /^example\/site-and-shop: blog\.example\.org is new in this group; raise revision to one never used before so visitors are asked again$/],
    ['merged groups', [], merge, /app\.example\.org is new/],
    ['a new host under a new cookie name', [], all(addBlog, rename), /blog\.example\.org is new/],
    ['merged groups under a new cookie name', [], all(merge, rename), /app\.example\.org is new/],
    ['a new host with a return to an earlier revision', [revision(2)], all(revision(1), addBlog), /blog\.example\.org is new/],
    ['a new host with a return to earlier tools', [tools('ga4'), tools('ga4', 'meta-pixel')], all(tools('ga4'), addBlog), /blog\.example\.org is new/],
    ['a removed host that comes back', [removeShop], (b) => b.groups[0].sites.push({ hosts: ['shop.example.org'], gtmId: 'GTM-AAA111' }), /shop\.example\.org is new/],
    ['a removed host that joins a new host under a new cookie name', [removeShop], (b) => b.groups.push({
      id: 'moved', consent: { ...b.groups[0].consent, cookie: { ...b.groups[0].consent.cookie, name: 'moved_consent' } },
      sites: [{ hosts: ['shop.example.org', 'new.example.org'], gtmId: 'GTM-AAA111' }],
    }), /new\.example\.org is new/],
  ])('rejects %s', async (_name, before, change, message) => {
    expect(broken(change, await deployed(...before))).toThrow(message);
  });

  it.each<[string, Change[], Change]>([
    ['a new host with a new revision', [], all(addBlog, revision(2))],
    ['a new host under a new cookie name with a new revision', [], all(addBlog, rename, revision(2))],
    ['a return to an earlier revision with the same hosts', [revision(2)], revision(1)],
    ['a removed host with a changed text', [], all(removeShop, (b) => (b.groups[0].consent.translations.en.consentModal.title = 'x'))],
  ])('accepts %s', async (_name, before, change) => {
    expect(broken(change, await deployed(...before))).not.toThrow();
  });

  it('records what was built when publishing fails, because part of it may be live', async () => {
    const dir = await deployed();
    await expect(deploy(broken(revision(2), dir)(), async () => { throw new Error('no'); })).rejects.toThrow('no');
    expect(broken(addBlog, dir)).toThrow(/blog\.example\.org is new/);
  });
});

describe('a change of what visitors agree to', () => {
  const consent = (b: Json) => b.groups[0].consent;
  const text = (b: Json) => consent(b).translations.en;
  const describeAgain = (b: Json) => (text(b).consentModal.description += ' And with partners.');
  const builtIn = (b: Json) => { delete consent(b).translations; consent(b).revision = 1; };

  /** Publishes the example client after `before`, then checks it after `change`. */
  const verdict = async (before: (b: Json) => void, change: (b: Json) => void, sameMeaning = false) => {
    const dir = copy();
    await deploy(broken(before, dir)(), async () => {});
    const revision = (loaded: ReturnType<typeof loadInstance>) => loaded.asked.find(({ cookie }) => cookie.startsWith('cookie example_consent '))!.revision;
    const published = revision(loadInstance(dir));
    broken(change, dir);
    try {
      return revision(loadInstance(dir, { sameMeaning })) === published ? 'silent' : 'asks';
    } catch (error) {
      expect((error as Error).message).toMatch(/example\/site-and-shop: the texts of the consent purposes changed; raise revision/);
      return 'stops';
    }
  };

  // silent: nobody is asked again; asks: the number changes by itself; stops: check wants a raised revision.
  it.each<[string, 'silent' | 'asks' | 'stops', (b: Json) => void, ((b: Json) => void)?, boolean?]>([
    ['a new banner title', 'silent', (b) => (text(b).consentModal.title = 'Hello')],
    ['a new button label', 'silent', (b) => (text(b).consentModal.acceptAllBtn = 'Yes')],
    ['a new footer', 'silent', (b) => (text(b).consentModal.footer = '<a href="https://example.org/p">p</a>')],
    ['a new colour', 'silent', (b) => (consent(b).theme = { accent: '#1b2a6b' })],
    ['a new description of the banner', 'stops', describeAgain],
    ['a new description of a purpose', 'stops', (b) => (text(b).preferencesModal.sections[1].description = 'Google Analytics 4 and more.')],
    ['an added language', 'stops', (b) => (consent(b).translations.pl = text(b))],
    ['a new description with a raised revision', 'asks', (b) => { describeAgain(b); consent(b).revision = 2; }],
    ['a new tool', 'asks', (b) => consent(b).tools.push('tiktok-pixel')],
    ['a typo fix with --same-meaning', 'silent', describeAgain, undefined, true],
    ['own texts in place of the built-in ones, under the same number', 'stops', (b) => (consent(b).revision = 2, consent(b).translations = JSON.parse(readFileSync(join(example, 'brands/example.json'), 'utf8')).groups[0].consent.translations), builtIn],
    ['another privacy link with the built-in texts', 'silent', (b) => (consent(b).policyHref = 'https://example.org/other'), builtIn],
  ])('%s: %s', async (_name, expected, change, before = () => {}, sameMeaning) => {
    expect(await verdict(before, (b) => { before(b); change(b); }, sameMeaning)).toBe(expected);
  });

  const lock = (dir: string) => JSON.parse(readFileSync(join(dir, 'consent-lock.json'), 'utf8')) as Json[];

  it('lets a record without the texts pass and completes it at the next publication', async () => {
    const dir = copy();
    await deploy(loadInstance(dir), async () => {});
    const complete = lock(dir);
    expect(complete.map((entry) => entry.purposes)).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/), expect.stringMatching(/^[0-9a-f]{64}$/)]);
    writeFileSync(join(dir, 'consent-lock.json'), JSON.stringify(complete.map(({ purposes, ...entry }) => entry)));
    await deploy(broken(describeAgain, dir)(), async () => {});
    expect(lock(dir).map((entry) => typeof entry.purposes)).toEqual(['string', 'string']);
    expect(lock(dir).map((entry) => entry.revision)).toEqual(complete.map((entry) => entry.revision));
  });

  it('keeps accepting a text once it was published with --same-meaning', async () => {
    const dir = copy();
    await deploy(loadInstance(dir), async () => {});
    broken(describeAgain, dir);
    await deploy(loadInstance(dir, { sameMeaning: true }), async () => {});
    expect(() => loadInstance(dir)).not.toThrow();
    expect(broken(describeAgain, dir)).toThrow(/raise revision/);
  });
});
