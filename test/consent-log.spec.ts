// The consent log as the browser sees it: real Chrome, the module built from this source (or a released version), and a receiver in
// memory or the Worker with local D1. Texts and hashes come from the archive a publication of an invented instance leaves behind.
import { test, expect, chromium, type Browser, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { decisionsOf, eraseDecisions, type Targets } from '../operations.ts';
import { workerFile } from '../cookiestack-edge/src/compose.ts';
import { deploy, loadInstance, moduleFile, servedFiles, textHashes } from '../cookiestack-edge/scripts/instance.ts';

const SITE = 'https://www.example.org';
const OLD = 'We use cookies for statistics, only if you agree.';
const NEW = 'The new wording of the banner.';
const own = (description: string) => ({ en: {
  consentModal: { title: 'Your privacy', description, acceptAllBtn: 'Accept all', acceptNecessaryBtn: 'Reject all', showPreferencesBtn: 'Settings', footer: '<a href="https://example.org/privacy">Privacy policy</a>' },
  preferencesModal: { title: 'Cookie settings', acceptAllBtn: 'Accept all', acceptNecessaryBtn: 'Reject all', savePreferencesBtn: 'Save', closeIconLabel: 'Close', sections: [
    { title: 'Necessary', linkedCategory: 'necessary' }, { title: 'Statistics', description: 'Google Analytics 4.', linkedCategory: 'analytics' }, { title: 'Marketing', description: 'Meta Pixel.', linkedCategory: 'marketing' },
  ] },
} });
const container = `window.google_tag_manager = { 'GTM-TEST123': {}, 'GTM-AAA111': {} };
new Image().src = 'https://t.example.org/g/collect?' + Math.random();`;

type Entry = { eventId: string; consentId: string; variant: string; purposes: string[]; action: string };
type Archive = { texts: Record<string, { lang: string; text: any }> };
let server: Server, browser: Browser, directory: string, instance: string, module: string;
/** What the page gets: the module and the settings block, replaced by publish(). */
let script = '', settings: Record<string, unknown> = {};
let route: number | 'lose-answer' | 'hold' = 204;
let delivered: Entry[] = [];
let stored = new Map<string, Entry>();
let held: ((status: number) => void)[] = [];
let hits = 0;
let worker: ((request: Request) => Promise<Response>) | undefined;

const archive = (): Archive => JSON.parse(readFileSync(join(instance, 'consent-texts.json'), 'utf8'));

/** Publishes the group with `change` in its consent settings and serves the banner of its first host. */
async function publish(change: { translations?: unknown; lang?: string; revision?: number }, version?: string) {
  const file = join(instance, 'brands', 'example.json');
  const brand = JSON.parse(readFileSync(file, 'utf8'));
  const group = brand.groups[0];
  delete group.consent.translations;
  Object.assign(group.consent, { revision: 1 }, change);
  writeFileSync(file, JSON.stringify(brand));
  const loaded = loadInstance(instance, { compare: false, moduleOf: () => module });
  await deploy(loaded, async () => {});
  const entry = loaded.entries.find(({ host }) => host === 'www.example.org')!;
  script = version ? readFileSync(`cookiestack-edge/versions/${version}.txt`, 'utf8') : module;
  settings = { ...entry.settings, gtmId: 'GTM-TEST123', gtmPath: undefined, sgtmOrigins: ['https://t.example.org'], logPath: '/_c/log', logVariants: textHashes(loaded, entry.host) };
  return loaded;
}

test.beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'consent-log-'));
  const [key, cert] = ['key.pem', 'cert.pem'].map((name) => join(directory, name));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=example.org', '-keyout', key!, '-out', cert!], { stdio: 'ignore' });
  module = (await build({ entryPoints: ['packages/site-consent/src/script.ts'], bundle: true, write: false, format: 'iife', target: 'es2022', loader: { '.css': 'text' }, logOverride: { 'ignored-bare-import': 'silent' } })).outputFiles[0]!.text;
  server = createServer({ key: await readFile(key!), cert: await readFile(cert!) }, async (request, response) => {
    const host = request.headers.host!.split(':')[0];
    if (host === 't.example.org') { hits++; response.writeHead(204).end(); }
    else if (host === 'stats.example.org') response.writeHead(200, { 'content-type': 'text/javascript' }).end('');
    else if (host === 'www.googletagmanager.com' || request.url?.startsWith('/x1y2/')) response.writeHead(200, { 'content-type': 'text/javascript' }).end(container);
    else if (worker && request.url?.startsWith('/_c/')) {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => !name.startsWith(':')) as [string, string][]);
      const answer = await worker(new Request(`${SITE}${request.url}`, { method: request.method!, headers, ...(chunks.length && { body: Buffer.concat(chunks) }) }));
      response.writeHead(answer.status, Object.fromEntries(answer.headers)).end(Buffer.from(await answer.arrayBuffer()));
    } else if (request.url === '/_c/log') {
      let body = '';
      for await (const chunk of request) body += chunk;
      const entry = JSON.parse(body) as Entry;
      delivered.push(entry);
      const answer = route === 'hold' ? await new Promise<number>((done) => held.push(done)) : route;
      if (typeof answer === 'number' && answer !== 204) return void response.writeHead(answer).end();
      if (!stored.has(entry.eventId)) stored.set(entry.eventId, entry);
      if (answer === 'lose-answer') { route = 204; return void request.socket.destroy(); }
      response.writeHead(204).end();
    } else if (request.url === '/_c/consent.js') response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' }).end(script);
    else {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(`<!doctype html><html lang="${new URL(request.url!, SITE).searchParams.get('lang') ?? 'en'}"><head><script type="application/json" id="visitor-prefs-config">${JSON.stringify(settings)}</script><script src="/_c/consent.js"></script></head><body><a href="#cookie-preferences">Cookie settings</a></body></html>`);
    }
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  browser = await chromium.launch({
    ...(process.platform === 'darwin' && { executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }),
    args: [`--host-resolver-rules=MAP * 127.0.0.1:${(server.address() as AddressInfo).port}`, '--ignore-certificate-errors', '--disable-blink-features=AutomationControlled'],
  });
});
test.afterAll(async () => { await browser?.close(); server?.closeAllConnections(); server?.close(); await rm(directory, { recursive: true, force: true }); });
test.beforeEach(async () => {
  route = 204; delivered = []; stored = new Map(); held = []; hits = 0;
  instance = await mkdtemp(join(directory, 'instance-'));
  cpSync('test/fixtures/client', instance, { recursive: true, filter: (path) => !path.endsWith('/dist') });
  await publish({ translations: own(OLD) });
});

const rows = () => [...stored.values()];
const text = (entry: Entry) => archive().texts[entry.variant]!.text.consentModal.description;
const button = (page: Page, name: string) => page.getByRole('button', { name }).first();
const kept = (page: Page) => page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('visitor-prefs-log:')));
const actions = () => delivered.map((entry) => entry.action);
const online = (page: Page) => page.evaluate(() => dispatchEvent(new Event('online')));
/** Settings, then only the statistics: takes marketing back from someone who accepted everything. */
async function onlyStatistics(page: Page) {
  await openSettings(page);
  await page.locator('#cc-main .pm .section__toggle[value="marketing"]').evaluate((toggle: HTMLInputElement) => toggle.click());
  await page.locator('#cc-main .pm [data-role="save"]').click();
}

async function visitor(init?: () => void) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error' && !/favicon|Failed to load resource/.test(message.text())) errors.push(message.text()); });
  const consent = async () => {
    const value = (await context.cookies()).find((one) => one.name === 'example_consent')?.value;
    return value ? JSON.parse(decodeURIComponent(value)).categories as string[] : undefined;
  };
  return { context, page, errors, consent };
}
async function waitForDecision(page: Page) {
  await page.waitForFunction(() => (window as { dataLayer?: { event?: string }[] }).dataLayer?.some((entry) => entry.event === 'cookieconsent_change'));
  await page.waitForLoadState('networkidle');
}
/** Opens the page as a visitor who has decided: waits until the stored decision is applied. */
async function revisit(page: Page) {
  await page.goto(`${SITE}/b`);
  await waitForDecision(page);
}
async function acceptAll(page: Page) {
  await page.goto(`${SITE}/a`);
  await button(page, 'Accept all').click();
  await expect.poll(() => hits).toBe(1);
  await expect.poll(() => stored.size).toBe(1);
}
async function openSettings(page: Page) {
  await page.getByRole('link', { name: 'Cookie settings' }).click();
}
async function withdraw(page: Page) {
  await openSettings(page);
  await page.locator('#cc-main .pm [data-role="necessary"]').click();
}
async function oneWithdrawalWithOldText() {
  await expect.poll(() => rows().map((row) => row.action)).toEqual(['first', 'withdraw']);
  const last = rows()[1]!;
  expect([last.purposes, last.consentId, text(last)]).toEqual([[], rows()[0]!.consentId, OLD]);
}

test('a refusal on the fallback copy sends nothing, and its cookies are removed when the server is back', async () => {
  const file = join(instance, 'instance.json'), brand = join(instance, 'brands/example.json');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...config, moduleVersion: '0.5.0', hosting: { type: 'server' }, consentLog: {} }));
  const example = JSON.parse(readFileSync(brand, 'utf8'));
  delete example.groups[0].sites[0].gtmPath;
  writeFileSync(brand, JSON.stringify(example));
  const loaded = await publish({ translations: own(OLD) });
  const entry = loaded.entries.find(({ host }) => host === 'www.example.org')!;
  settings = {};
  // The settings block of the fallback copy, run by the module built from this source.
  script = servedFiles(loaded).get(entry.host)!.replace(moduleFile(entry.version), () => module);
  const { context, page, consent } = await visitor();
  const forgotten: number[] = [];
  let status = 502;
  await context.addCookies([{ name: 'FPID', value: 'old', domain: '.example.org', path: '/', httpOnly: true, secure: true }]);
  const hasCookie = async () => (await context.cookies()).some(({ name }) => name === 'FPID');
  await page.route('**/_c/forget?analytics&marketing', async (intercept) => {
    if (intercept.request().method() === 'POST') forgotten.push(status);
    await intercept.fulfill({ status, headers: status === 204 ? { 'set-cookie': 'FPID=; Max-Age=0; Domain=example.org; Path=/; Secure; HttpOnly' } : {} });
  });
  await page.goto(SITE);
  await button(page, 'Reject all').click();
  await expect.poll(consent).toEqual(['necessary']);
  await expect.poll(() => forgotten).toEqual([502]);
  status = 204;
  await page.reload({ waitUntil: 'networkidle' });
  expect([delivered, forgotten, await hasCookie(), hits]).toEqual([[], [502, 204], false, 0]);
  await context.close();
});

test('a first refusal is remembered and sends nothing', async () => {
  const { context, page, errors, consent } = await visitor();
  await page.goto(`${SITE}/a`);
  await button(page, 'Reject all').click();
  await expect.poll(consent).toEqual(['necessary']);
  await openSettings(page);
  await page.locator('#cc-main .pm [data-role="necessary"]').click();
  await page.reload({ waitUntil: 'networkidle' });
  await expect(button(page, 'Accept all')).toBeHidden();
  expect([await consent(), delivered, errors]).toEqual([['necessary'], [], []]);
  await context.close();
});

test('a refusal after a new revision is logged only when something was accepted before', async () => {
  const refused = await visitor();
  const accepted = await visitor();
  await refused.page.goto(`${SITE}/a`);
  await button(refused.page, 'Reject all').click();
  await accepted.page.goto(`${SITE}/a`);
  await button(accepted.page, 'Accept all').click();
  await expect.poll(actions).toEqual(['first']);
  await publish({ revision: 2, translations: own(NEW) });
  for (const { page, consent } of [refused, accepted]) {
    await page.goto(`${SITE}/b`);
    await button(page, 'Reject all').click();
    await expect.poll(consent).toEqual(['necessary']);
    await page.waitForLoadState('networkidle');
  }
  await expect.poll(actions).toEqual(['first', 'again']);
  expect(delivered[1]!.purposes).toEqual([]);
  expect(delivered[1]!.consentId).toBe(delivered[0]!.consentId);
  await Promise.all([refused.context.close(), accepted.context.close()]);
});

test('after a new revision a refusal counts what another tab accepted meanwhile', async () => {
  const refused = await visitor();
  const accepted = await visitor();
  await refused.page.goto(SITE);
  await button(refused.page, 'Reject all').click();
  await acceptAll(accepted.page);
  await publish({ revision: 2, translations: own(NEW) });
  const decide = async ({ context, page, consent }: typeof refused, firstChoice: string) => {
    const other = await context.newPage();
    await Promise.all([page, other].map(async (tab) => {
      await tab.goto(SITE);
      await expect(button(tab, 'Reject all')).toBeVisible();
    }));
    const before = delivered.length;
    await button(page, firstChoice).click();
    await expect.poll(() => delivered.length).toBe(before + 1);
    await button(other, 'Reject all').press('Enter');
    await waitForDecision(other);
    expect(await consent()).toEqual(['necessary']);
    await context.close();
    return delivered.slice(before).map(({ action, purposes }) => [action, purposes]);
  };
  const withdrawal = await decide(refused, 'Accept all');
  const repeated = await decide(accepted, 'Reject all');
  expect({ withdrawal, repeated }).toEqual({
    withdrawal: [['again', ['analytics', 'marketing']], ['again', []]],
    repeated: [['again', []]],
  });
});

test('on a first visit a refusal takes back what another tab accepted', async () => {
  const { context, page, consent, errors } = await visitor();
  const other = await context.newPage();
  await Promise.all([page, other].map(async (tab) => {
    await tab.goto(SITE);
    await expect(button(tab, 'Reject all')).toBeVisible();
  }));
  await button(page, 'Accept all').click();
  await expect.poll(actions).toEqual(['first']);
  await button(other, 'Reject all').press('Enter');
  await waitForDecision(other);
  await expect.poll(actions).toEqual(['first', 'withdraw']);
  expect(delivered.map(({ purposes }) => purposes)).toEqual([['analytics', 'marketing'], []]);
  expect(delivered[1]!.consentId).toBe(delivered[0]!.consentId);
  expect([await consent(), errors]).toEqual([['necessary'], []]);
  await context.close();
});

test('a withdrawal leaves before the page is silenced and reloaded', async () => {
  const { context, page, consent, errors } = await visitor();
  route = 'hold';
  await page.goto(`${SITE}/a`);
  await button(page, 'Accept all').click();
  await expect.poll(() => held.length).toBe(1);
  await expect.poll(() => hits).toBe(1);
  // The acceptance is still unanswered: the withdrawal does not wait for it, and the reload does not wait for either.
  await Promise.all([page.waitForEvent('load'), withdraw(page)]);
  await expect.poll(actions).toEqual(['first', 'withdraw']);
  expect([await consent(), hits, errors]).toEqual([['necessary'], 1, []]);
  held.splice(0).forEach((answer) => answer(204));
  await context.close();
});

test('a withdrawal after an unanswered consent is the only entry sent before the reload', async () => {
  const { context, page, consent } = await visitor();
  route = 503;
  await page.goto(SITE);
  await Promise.all([
    page.waitForResponse((response) => response.url() === `${SITE}/_c/log` && response.status() === 503),
    button(page, 'Accept all').click(),
  ]);
  await expect.poll(() => hits).toBe(1);
  route = 204;
  await Promise.all([page.waitForEvent('load'), withdraw(page)]);
  await expect.poll(actions).toContain('withdraw');
  expect(actions()).toEqual(['first', 'withdraw']);
  expect(await consent()).toEqual(['necessary']);
  await context.close();
});

test('nothing of the log is kept in the browser and entries of older versions are removed', async () => {
  const { context, page, errors } = await visitor();
  const old = () => page.evaluate(() => { for (const i of [1, 2]) localStorage.setItem(`visitor-prefs-log:100000000000${i}:old-${i}`, '{"eventId":"old"}'); localStorage.setItem('other', 'stays'); });
  route = 503;
  await page.goto(`${SITE}/a`);
  await old();
  await page.reload({ waitUntil: 'networkidle' });
  expect([await kept(page), delivered]).toEqual([[], []]);
  await button(page, 'Accept all').click();
  await expect.poll(() => delivered.length).toBe(1);
  expect(await kept(page)).toEqual([]);
  // Also on a page without a log.
  delete settings.logPath;
  delete settings.logVariants;
  await old();
  await revisit(page);
  expect([await kept(page), await page.evaluate(() => localStorage.getItem('other')), delivered.length, errors]).toEqual([[], 'stays', 1, []]);
  await context.close();
});

test('a consent made without network goes out when the network is back, on the same page', async () => {
  const { context, page, errors } = await visitor();
  await page.goto(`${SITE}/a`);
  await expect(button(page, 'Accept all')).toBeVisible();
  await context.setOffline(true);
  await button(page, 'Accept all').click();
  await page.waitForTimeout(500);
  expect(delivered).toEqual([]);
  await context.setOffline(false);
  await expect.poll(() => rows().map((row) => row.action)).toEqual(['first']);
  expect([delivered.length, errors]).toEqual([1, []]);
  await context.close();
});

test('a withdrawal without network has no entry, and the choice works', async () => {
  const { context, page, consent } = await visitor();
  await acceptAll(page);
  await context.setOffline(true);
  await withdraw(page);
  await expect.poll(consent).toEqual(['necessary']);
  await page.waitForTimeout(500); // the reload fails without network
  await context.setOffline(false);
  await revisit(page);
  expect([actions(), hits, await consent()]).toEqual([['first'], 1, ['necessary']]);
  await context.close();
});

test('an entry whose answer is lost is sent again with the same id and stored once', async () => {
  const { context, page, errors } = await visitor();
  route = 'lose-answer';
  await page.goto(`${SITE}/a`);
  await button(page, 'Accept all').click();
  await expect.poll(() => stored.size).toBe(1);
  await page.waitForTimeout(200);
  await online(page);
  await expect.poll(() => delivered.length).toBe(2);
  expect(delivered[1]).toEqual(delivered[0]);
  expect([rows().length, errors]).toEqual([1, []]);
  await context.close();
});

test('d: the entry points at the text that was on screen, not the one published meanwhile', async () => {
  const { context, page, errors } = await visitor();
  await page.goto(`${SITE}/a`);
  await expect(button(page, 'Accept all')).toBeVisible();
  await publish({ translations: own(NEW) });
  await button(page, 'Accept all').click();
  await expect.poll(() => rows().map(text)).toEqual([OLD]);
  expect(errors).toEqual([]);
  await context.close();
});

test('e: with storage that throws, each choice is delivered once and works as before', async () => {
  const { context, page, errors, consent } = await visitor(() => Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('denied', 'SecurityError'); } }));
  await page.goto(`${SITE}/a`);
  await button(page, 'Accept all').click();
  await expect.poll(() => hits).toBe(1);
  await expect.poll(() => delivered.length).toBe(1);
  await Promise.all([page.waitForEvent('load'), withdraw(page)]);
  expect(await consent()).toEqual(['necessary']);
  await expect.poll(() => delivered.length).toBe(2);
  await revisit(page);
  expect(delivered.map((entry) => entry.action)).toEqual(['first', 'withdraw']);
  expect(hits).toBe(1);
  expect(errors).toEqual([]);
  await context.close();
});

test('@J02 f: tags wait for consent, more page views add no entry, a withdrawal stops them and is logged', async () => {
  const { context, page, errors, consent } = await visitor();
  const tagRuns = () => page.evaluate(() => 'google_tag_manager' in window);
  const serviceCookie = async () => (await context.cookies()).some((one) => one.name === '_ga');
  await page.goto(`${SITE}/a`);
  await expect(button(page, 'Reject all')).toBeVisible();
  expect([await tagRuns(), hits]).toEqual([false, 0]);
  await button(page, 'Reject all').click();
  await expect.poll(consent).toEqual(['necessary']);
  expect([await tagRuns(), hits, delivered]).toEqual([false, 0, []]);
  await openSettings(page);
  await page.locator('#cc-main .pm [data-role="all"]').click();
  await expect.poll(() => hits).toBe(1);
  await page.evaluate(() => { document.cookie = '_ga=1; path=/'; });
  for (let view = 0; view < 3; view++) await revisit(page);
  expect(rows().map((row) => [row.action, row.purposes])).toEqual([['change', ['analytics', 'marketing']]]);
  expect(delivered.length).toBe(1);
  expect(await serviceCookie()).toBe(true);
  const before = hits;
  await Promise.all([page.waitForEvent('load'), withdraw(page)]);
  await expect.poll(() => rows().map((row) => row.action)).toEqual(['change', 'withdraw']);
  await page.waitForLoadState('networkidle');
  expect(await consent()).toEqual(['necessary']);
  expect([await tagRuns(), hits, await serviceCookie()]).toEqual([false, before, false]);
  expect(errors).toEqual([]);
  await context.close();
});

// A sign-in parameter keeps GTM waiting, so the second choice does not reload the page.
for (const status of [204, 503, 403, 429]) test(`${status === 204 ? '@J05 ' : status === 503 ? '@J03 ' : ''}a second choice on one page with the first answered ${status}`, async () => {
  const { context, page, errors } = await visitor();
  route = 'hold';
  await page.goto(`${SITE}/a?token=1`);
  await button(page, 'Accept all').click();
  await expect.poll(() => held.length).toBe(1);
  await onlyStatistics(page);
  await page.waitForTimeout(200);
  expect(delivered.length).toBe(1);
  route = 204;
  held.shift()!(status);
  await page.waitForLoadState('networkidle');
  if (status !== 204) {
    expect([actions(), rows()]).toEqual([['first'], []]);
    await online(page);
  }
  await expect.poll(() => rows().map((row) => row.action)).toEqual(['first', 'withdraw']);
  if (status !== 204) expect(delivered[1]).toEqual(delivered[0]);
  expect([delivered.length, errors]).toEqual([status === 204 ? 2 : 3, []]);
  await context.close();
});

test('the next choice sends what is waiting first, and a reload ends the attempts', async () => {
  const { context, page } = await visitor();
  route = 503;
  await page.goto(`${SITE}/a?token=1`);
  await button(page, 'Accept all').click();
  await expect.poll(() => delivered.length).toBe(1);
  route = 204;
  await onlyStatistics(page);
  await expect.poll(actions).toEqual(['first', 'first', 'withdraw']);
  route = 503;
  await openSettings(page);
  await page.locator('#cc-main .pm [data-role="all"]').click();
  await expect.poll(() => delivered.length).toBe(4);
  route = 204;
  await revisit(page);
  await online(page);
  await page.waitForTimeout(200);
  expect(delivered.length).toBe(4);
  await context.close();
});

for (const [status, sends] of [[400, 1], [409, 1], [413, 1], [403, 2], [429, 2], [503, 2]] as const) {
  test(`an answer ${status} ${sends === 2 ? 'keeps the entry for another try' : 'drops the entry'}`, async () => {
    const { context, page } = await visitor();
    route = status;
    await page.goto(`${SITE}/a`);
    await button(page, 'Accept all').click();
    await expect.poll(() => delivered.length).toBe(1);
    await page.waitForLoadState('networkidle');
    await online(page);
    await page.waitForTimeout(300);
    expect(delivered.length).toBe(sends);
    await context.close();
  });
}

test('the settings show the choice number only with the log on', async () => {
  const number = (page: Page) => page.locator('#cc-main .pm').getByText(/choice number|numer twojego wyboru/i);
  for (const [lang, label] of [['pl', 'Numer Twojego wyboru'], ['en', 'Your choice number'], ['de', 'Your choice number']] as const) {
    delivered = [];
    const { context, page, errors } = await visitor();
    await page.goto(`${SITE}/a?lang=${lang}`);
    await button(page, 'Settings').click();
    await expect(page.locator('#cc-main .pm__title')).toBeVisible();
    await expect(number(page)).toHaveCount(0);
    await page.locator('#cc-main .pm [data-role="all"]').click();
    await expect.poll(() => delivered.length).toBeGreaterThan(0);
    const { consentId } = delivered.at(-1)!;
    await openSettings(page);
    await expect(number(page)).toHaveText(`${label}: ${consentId}`);
    await expect(number(page)).toBeVisible();
    expect(await number(page).evaluate((element) => { getSelection()!.selectAllChildren(element); return getSelection()!.toString(); })).toContain(consentId);
    await page.locator('#cc-main .pm [data-role="all"]').click();
    await revisit(page);
    await openSettings(page);
    await expect(number(page)).toHaveCount(1);
    expect(errors).toEqual([]);
    await context.close();
  }
  delete settings.logPath;
  delete settings.logVariants;
  const { context, page } = await visitor();
  await page.goto(`${SITE}/a`);
  await button(page, 'Accept all').click();
  await expect.poll(() => hits).toBeGreaterThan(0);
  await openSettings(page);
  await expect(page.locator('#cc-main .pm__title')).toBeVisible();
  await expect(number(page)).toHaveCount(0);
  await context.close();
});

test('without a log address nothing is kept or sent', async () => {
  const { context, page, errors } = await visitor();
  delete settings.logPath;
  delete settings.logVariants;
  await page.goto(`${SITE}/a`);
  await button(page, 'Accept all').click();
  await expect.poll(() => hits).toBe(1);
  await revisit(page);
  expect(await kept(page)).toEqual([]);
  expect(delivered).toEqual([]);
  expect(errors).toEqual([]);
  await context.close();
});

/** Every word of the banner and the settings, as Chrome shows it and as the archived text gives it. */
const onScreen = (page: Page) => page.evaluate(() => [...document.querySelectorAll('#cc-main .cm__title, #cm__desc, #cc-main .cm__btn, #cc-main .cm__footer a, #cc-main .pm__title, #cc-main .pm__section-title, #cc-main .pm__section-desc, #cc-main .pm__btn')]
  .map((one) => one.textContent!.replace(/\s+/g, ' ').trim()).filter(Boolean).sort());
const archived = (page: Page, { consentModal: c, preferencesModal: p }: any, action = 'first') => page.evaluate((parts) => parts.map((part) => {
  const element = document.createElement('div');
  element.innerHTML = part;
  return element.textContent!.replace(/\s+/g, ' ').trim();
}).filter(Boolean).sort(), [c.title, c.description.replace('{{revisionMessage}}', action === 'again' ? c.revisionMessage ?? '' : ''), c.acceptAllBtn, c.acceptNecessaryBtn, c.showPreferencesBtn, c.footer ?? '',
  p.title, p.acceptAllBtn, p.acceptNecessaryBtn, p.savePreferencesBtn, ...p.sections.flatMap((section: any) => [section.title ?? '', section.description ?? ''])] as string[]);

for (const version of [undefined, '0.4.0', '0.4.1', '0.4.3']) {
  for (const [name, lang, change] of [['built-in PL', 'pl', {}], ['built-in EN', 'en', {}], ['built-in for another language', 'de', { lang: 'de' }], ['own', 'en', { translations: own(OLD) }]] as const) {
    test(`${name} text of ${version ?? 'this source'} is the text in the archive`, async () => {
      await publish(change, version);
      const { context, page, errors } = await visitor();
      await page.goto(`${SITE}/a?lang=${lang}`);
      await expect(page.locator('#cc-main .cm__title')).toBeVisible();
      await openSettings(page);
      const shown = await onScreen(page);
      const key = lang === 'de' ? 'pl' : lang;
      const hash = (settings.logVariants as Record<string, string>)[key]!;
      expect(shown).toEqual(await archived(page, archive().texts[hash]!.text));
      // The released versions do not log; the source also names that very hash in its entry.
      if (!version) {
        await page.locator('#cc-main .pm [data-role="all"]').click();
        await expect.poll(() => rows().map((row) => row.variant)).toEqual([hash]);
      }
      expect(errors).toEqual([]);
      await context.close();
    });
  }
}

test('withdrawal silences the page, denies consent and reloads even if the log cannot start a request', async () => {
  const { page, context, consent, errors } = await visitor();
  await acceptAll(page);
  await page.evaluate(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new Error('storage disabled'); } });
    window.fetch = () => { throw new Error('fetch unavailable'); };
    addEventListener('pagehide', () => {
      const updates = (window as any).dataLayer.filter((item: any) => item[1] === 'update');
      sessionStorage.setItem('beforeReload', JSON.stringify([!!document.querySelector('meta[data-tsa-silence]'), updates.at(-1)[2].analytics_storage]));
    });
  });
  await Promise.all([page.waitForEvent('load'), withdraw(page)]);
  expect(await consent()).toEqual(['necessary']);
  expect(errors).toEqual([]);
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('beforeReload')!))).toEqual([true, 'denied']);
  expect(hits).toBe(1);
  await context.close();
});

test('the archive and action reproduce the text and policy link on the first and revised banners', async () => {
  const { context, page } = await visitor();
  for (const revision of [0, 1]) {
    await publish({ revision, lang: 'pl' });
    const { logPath, logVariants, ...site } = settings;
    script = workerFile(module, { settings: site, hosts: ['www.example.org'], log: { days: 365, variants: logVariants as Record<string, string>, accepted: {} } });
    settings = { lang: 'en', policyHref: '/privacy-v2' };
    await page.goto(SITE);
    const link = page.locator('#cc-main .cm__footer a');
    await expect(link).toBeVisible();
    const href = await link.getAttribute('href');
    await openSettings(page);
    const shown = await onScreen(page);
    // A first refusal has no entry: accept first, so that the refusal on the revised banner is one.
    await page.locator(`#cc-main .pm [data-role="${revision ? 'necessary' : 'all'}"]`).click();
    await expect.poll(() => stored.size).toBe(revision + 1);
    const { variant, action } = rows()[revision]!;
    const { lang, text } = archive().texts[variant]!;
    expect(lang).toBe('en');
    expect.soft(action).toBe(revision ? 'again' : 'first');
    expect.soft(shown).toEqual(await archived(page, text, action));
    expect.soft(href).toBe(await page.evaluate((footer) => new DOMParser().parseFromString(footer, 'text/html').querySelector('a')!.getAttribute('href'), text.consentModal.footer));
  }
  expect(rows()[0]!.variant).toBe(rows()[1]!.variant);
  await context.close();
});

test('a withdrawal is stored with the old text, and the operator can remove the person', async () => {
  const bundle = join(directory, 'handler.mjs');
  await build({ entryPoints: ['cookiestack-edge/src/handler.ts'], bundle: true, format: 'esm', outfile: bundle });
  const { createHandler } = await import(pathToFileURL(bundle).href);
  const { Miniflare, convertV4MiniflareOptions } = createRequire(join(process.cwd(), 'cookiestack-edge/package.json'))('miniflare');
  const miniflare = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default {}', d1Databases: ['CONSENT_LOG'], ratelimits: { CONSENT_LIMIT: { namespace_id: '1', simple: { limit: 10, period: 60 } } } }));
  const { context, page, errors, consent } = await visitor();
  try {
    const env = await miniflare.getBindings();
    const file = join(instance, 'instance.json');
    const { hosting, ...rest } = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...rest, hosting: { ...hosting, databaseId: '11111111-2222-4333-8444-555555555555' }, consentLog: {} }));
    const serve = async (description: string) => {
      const loaded = await publish({ translations: own(description) });
      const handler = createHandler({ entries: loaded.entries, files: { [loaded.instance.moduleVersion]: module } });
      worker = (request) => handler.fetch(request, env, { passThroughOnException() {}, waitUntil() {} });
    };
    const rows = async () => (await env.CONSENT_LOG.prepare('SELECT action FROM decisions ORDER BY received').all().catch(() => ({ results: [] }))).results as { action: string }[];
    await serve(OLD);
    await page.goto(SITE);
    await button(page, 'Accept all').click();
    await expect.poll(async () => (await rows()).length).toBe(1);
    await expect.poll(() => hits).toBe(1);
    await serve(NEW);
    await Promise.all([page.waitForEvent('load'), withdraw(page)]);
    await expect.poll(consent).toEqual(['necessary']);
    await expect.poll(async () => (await rows()).length).toBe(2);
    await revisit(page);
    expect((await rows()).map((entry) => entry.action)).toEqual(['first', 'withdraw']);
    expect(hits).toBe(1);
    expect(errors).toEqual([]);
    const targets = { log: async (sql, params) => (await env.CONSENT_LOG.prepare(sql).bind(...params).all()).results } as Partial<Targets> as Targets;
    const value = (await context.cookies()).find((one) => one.name === 'example_consent')!.value;
    const { consentId } = JSON.parse(decodeURIComponent(value));
    const held = await decisionsOf(instance, targets, consentId);
    expect(held.map((one) => [one.action, one.purposes, archive().texts[one.variant]!.text.consentModal.description])).toEqual([
      ['first', ['analytics', 'marketing'], OLD], ['withdraw', [], OLD],
    ]);
    expect(await eraseDecisions(instance, targets, consentId)).toBe(2);
    expect(await decisionsOf(instance, targets, consentId)).toEqual([]);
  } finally {
    worker = undefined;
    await context.close();
    await miniflare.dispose();
  }
});
