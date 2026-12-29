import { test, expect, chromium, type Browser, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Real Chrome, the Worker's own code on the site's host and a stand-in measurement server on a sibling host that sets the three HttpOnly cookies.
// Every host name resolves to the local server, so nothing leaves the machine.
const SITE = 'https://www.example.test';
const settings = { sourceBrand: 'example', gtmId: 'GTM-TEST123', tools: ['ga4', 'meta-pixel'], sgtmOrigins: ['https://t.example.test'], cookie: { name: 'ex_consent', domain: 'example.test' }, policyHref: '/privacy', lang: 'en' };
/** The container: one hit with the granted categories, as the tags would send it. */
const container = `window.google_tag_manager = { 'GTM-TEST123': {} };
const update = window.dataLayer.filter((e) => e[0] === 'consent' && e[1] === 'update').at(-1)[2];
new Image().src = 'https://t.example.test/g/collect?' + ['analytics_storage', 'ad_storage'].filter((key) => update[key] === 'granted').join('&') + '&' + Math.random();`;

let server: Server, browser: Browser, directory: string;
let forgotten: string[] = [];

test.beforeAll(async () => {
 directory = await mkdtemp(join(tmpdir(), 'forget-'));
 const [key, cert, worker] = ['key.pem', 'cert.pem', 'worker.mjs'].map((name) => join(directory, name));
 execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=example.test', '-keyout', key, '-out', cert], { stdio: 'ignore' });
 await build({ entryPoints: ['cookiestack-edge/src/handler.ts'], bundle: true, format: 'esm', outfile: worker });
 const module = await build({ entryPoints: ['packages/site-consent/src/script.ts'], bundle: true, write: false, format: 'iife', target: 'es2022', loader: { '.css': 'text' }, logOverride: { 'ignored-bare-import': 'silent' } });
 const { createHandler } = await import(pathToFileURL(worker).href);
 const handler = createHandler({ entries: [{ host: 'www.example.test', zone: 'example.test', version: '1.0.0', settings, hosts: ['www.example.test'] }], files: { '1.0.0': module.outputFiles[0].text } });

 server = createServer({ key: await readFile(key), cert: await readFile(cert) }, async (request, response) => {
  const host = request.headers.host!.split(':')[0];
  const url = new URL(request.url!, `https://${host}`);
  if (host === 't.example.test') {
   const set = (name: string) => `${name}=1; Max-Age=600; Domain=example.test; Path=/; Secure; HttpOnly`;
   const names = [...(url.searchParams.has('analytics_storage') ? ['FPID', 'FPLC'] : []), ...(url.searchParams.has('ad_storage') ? ['_gtmeec'] : [])];
   response.writeHead(204, { 'set-cookie': names.map(set) }).end();
  } else if (host === 'www.googletagmanager.com') {
   response.writeHead(200, { 'content-type': 'text/javascript' }).end(container);
  } else if (url.pathname.startsWith('/_c/')) {
   if (url.pathname === '/_c/forget') forgotten.push(url.search);
   const answer = await handler.fetch(new Request(url, { method: request.method, headers: request.headers as Record<string, string> }), {}, { passThroughOnException() {} });
   response.writeHead(answer.status, { ...Object.fromEntries(answer.headers), 'set-cookie': answer.headers.getSetCookie() }).end(await answer.text());
  } else {
   response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><html lang="en"><head><script src="/_c/consent.js"></script></head><body><a href="/b">next</a> <a href="#cookie-preferences">Cookie settings</a></body></html>');
  }
 });
 await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
 browser = await chromium.launch({
  ...(process.platform === 'darwin' && { executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }),
  // AutomationControlled: the banner library hides itself from automated browsers.
  args: [`--host-resolver-rules=MAP * 127.0.0.1:${(server.address() as AddressInfo).port}`, '--ignore-certificate-errors', '--disable-blink-features=AutomationControlled'],
 });
});
test.afterAll(async () => { await browser?.close(); server?.closeAllConnections(); server?.close(); await rm(directory, { recursive: true, force: true }); });

async function visitor() {
 forgotten = [];
 const context = await browser.newContext({ ignoreHTTPSErrors: true });
 const page = await context.newPage();
 const errors: string[] = [];
 page.on('pageerror', (error) => errors.push(error.message));
 page.on('console', (message) => { if (message.type() === 'error' && !message.text().includes('favicon')) errors.push(message.text()); });
 const cookies = async () => (await context.cookies()).map((one) => one.name).filter((name) => ['FPID', 'FPLC', '_gtmeec'].includes(name)).sort();
 return { context, page, errors, cookies };
}
const ALL = ['FPID', 'FPLC', '_gtmeec'];
const button = (page: Page, name: string) => page.getByRole('button', { name }).first();
async function secondPage(page: Page) {
 await page.getByRole('link', { name: 'next' }).click();
 await page.waitForURL(`${SITE}/b`);
 await page.waitForFunction(() => (window as { dataLayer?: { event?: string }[] }).dataLayer?.some((entry) => entry.event === 'cookieconsent_change'));
 await page.waitForLoadState('networkidle');
}
/** Accepts everything, then switches the given categories off in the settings; the module reloads the page. */
async function withdraw(page: Page, cookies: () => Promise<string[]>, ...off: string[]) {
 await page.goto(`${SITE}/a`);
 await button(page, 'Accept all').click();
 await expect.poll(cookies).toEqual(ALL);
 await page.getByRole('link', { name: 'Cookie settings' }).click();
 if (off.length === 2) await Promise.all([page.waitForEvent('load'), page.locator('#cc-main .pm [data-role="necessary"]').click()]);
 else {
  await page.locator(`#cc-main input[value="${off[0]}"]`).dispatchEvent('click');
  await expect(page.locator(`#cc-main input[value="${off[0]}"]`)).not.toBeChecked();
  await Promise.all([page.waitForEvent('load'), page.locator('#cc-main .pm [data-role="save"]').click()]);
 }
}

for (const [name, off, left, query] of [
 ['everything', ['analytics', 'marketing'], [], '?analytics&marketing'],
 ['analytics', ['analytics'], ['_gtmeec'], '?analytics'],
 ['marketing', ['marketing'], ['FPID', 'FPLC'], '?marketing'],
] as const) {
 test(`withdrawing ${name} removes its server cookies and they do not come back`, async () => {
  const { context, page, errors, cookies } = await visitor();
  await withdraw(page, cookies, ...off);
  await expect.poll(cookies).toEqual(left);
  await secondPage(page);
  expect(await cookies()).toEqual(left);
  expect(forgotten).toEqual([query]);
  expect(errors).toEqual([]);
  await context.close();
 });
}

test('a first refusal removes cookies left from before; the next page asks for nothing', async () => {
 const { context, page, errors, cookies } = await visitor();
 await context.addCookies(ALL.map((name) => ({ name, value: 'old', domain: '.example.test', path: '/', secure: true, httpOnly: true })));
 await page.goto(`${SITE}/a`);
 expect(await cookies()).toEqual(ALL);
 await page.locator('#cc-main .cm [data-role="necessary"]').click();
 await expect.poll(cookies).toEqual([]);
 await secondPage(page);
 expect(await cookies()).toEqual([]);
 expect(forgotten).toEqual(['?analytics&marketing']);
 expect(errors).toEqual([]);
 await context.close();
});
