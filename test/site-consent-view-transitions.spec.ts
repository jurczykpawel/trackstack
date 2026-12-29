import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { build } from 'esbuild';

// Astro's <ClientRouter /> takes the attributes of <html>, the head and the `body` from the next page, with `astro:before-swap` and `astro:after-swap` on document around it; `router` mimics that.
const config = { sourceBrand: 'example', gtmId: 'GTM-TEST123', tools: ['ga4'], sgtmOrigins: [], cookie: { name: 'ex_consent', storageKey: 'ex_cc' }, translations: { en: { consentModal: { title: 'Cookies', acceptAllBtn: 'Accept all', acceptNecessaryBtn: 'Reject all', showPreferencesBtn: 'Settings' }, preferencesModal: { title: 'Settings', acceptAllBtn: 'Accept all', acceptNecessaryBtn: 'Reject all', savePreferencesBtn: 'Save', sections: [] } } } };
const router = `document.addEventListener('click', async (e) => { const a = e.target.closest('a[data-nav]'); if (!a) return; e.preventDefault();
 const next = new DOMParser().parseFromString(await (await fetch(a.href)).text(), 'text/html'); document.dispatchEvent(new Event('astro:before-swap'));
 const root = document.documentElement; for (const { name } of [...root.attributes]) root.removeAttribute(name); for (const { name, value } of next.documentElement.attributes) root.setAttribute(name, value);
 document.head.replaceChildren(...next.head.children); document.body.replaceWith(next.body); document.dispatchEvent(new Event('astro:after-swap')); });`;
const html = (withRouter: boolean, other: string) => `<!doctype html><html lang="en"><head><script type="application/json" id="visitor-prefs-config">${JSON.stringify(config)}</script><script src="/visitor-prefs.js"></script>${withRouter ? `<script>${router}</script>` : ''}</head><body><a data-nav href="${other}">go</a> <a href="#cookie-preferences">Cookie settings</a></body></html>`;
let bundle = '';
test.beforeAll(async () => {
 const out = await build({ entryPoints: ['packages/site-consent/src/script.ts'], bundle: true, write: false, format: 'iife', target: 'es2022', loader: { '.css': 'text' }, logOverride: { 'ignored-bare-import': 'silent' } });
 bundle = out.outputFiles[0].text;
});
async function site(page: Page, withRouter: boolean, firstBundle = bundle) {
 await page.addInitScript(() => Object.defineProperty(navigator, 'webdriver', { get: () => false })); // the library hides the banner from automated browsers
 await page.route('**/*', (route) => {
  const path = new URL(route.request().url()).pathname;
  if (path === '/visitor-prefs.js') return route.fulfill({ contentType: 'text/javascript', body: firstBundle });
  if (path === '/a' || path === '/b') {
   return route.fulfill({ contentType: 'text/html', body: html(withRouter, path === '/a' ? '/b' : '/a') });
  }
  return route.abort();
 });
 await page.goto('http://127.0.0.1:44327/a');
 firstBundle = bundle;
}
const go = async (page: Page, to: string) => { await page.getByRole('link', { name: 'go' }).click(); await expect.poll(() => page.evaluate(() => document.querySelector('a[data-nav]')?.getAttribute('href'))).toBe(to === '/b' ? '/a' : '/b'); };

test('banner without a decision is still visible after a view transition', async ({ page }) => {
 await site(page, true);
 await expect(page.getByRole('button', { name: 'Accept all' })).toBeVisible();
 const look = () => page.evaluate(() => { const box = document.querySelector('#cc-main .cm')!; return { position: getComputedStyle(box).position, visibility: getComputedStyle(box).visibility, root: document.documentElement.className }; });
 const before = await look();
 await go(page, '/b');
 await expect(page.getByRole('button', { name: 'Accept all' })).toBeVisible();
 expect(before.position).toBe('fixed');
 expect(await look()).toEqual(before);
 await go(page, '/a'); // and after the next one
 expect(await look()).toEqual(before);
});
test('settings link opens the preferences after a decision and a view transition', async ({ page }) => {
 await site(page, true);
 await page.getByRole('button', { name: 'Reject all' }).click();
 await go(page, '/b');
 await page.getByRole('link', { name: 'Cookie settings' }).click();
 await expect(page.getByRole('button', { name: 'Save' })).toBeVisible();
});
test('without a router the banner behaves as before', async ({ page }) => {
 await site(page, false);
 await page.getByRole('button', { name: 'Reject all' }).click();
 await page.getByRole('link', { name: 'Cookie settings' }).click();
 await expect(page.getByRole('button', { name: 'Save' })).toBeVisible();
});

for (const choice of ['Accept all', 'Reject all']) {
 test(`keeps the 0.4.3 decision after an upgrade: ${choice}`, async ({ page }) => {
  const gtm: string[] = [];
  page.on('request', request => { if (request.url().includes('/gtm.js')) gtm.push(request.url()); });
  await site(page, false, readFileSync('cookiestack-edge/versions/0.4.3.txt', 'utf8'));
  await page.getByRole('button', { name: choice }).click();
  const cookie = () => page.evaluate(() => document.cookie);
  const saved = await cookie();
  expect(saved).toContain('ex_consent=');
  // The first page's own request is reported late at times: it has to be in before the count of the reloaded page starts.
  await expect.poll(() => gtm.length).toBe(choice === 'Accept all' ? 1 : 0);
  gtm.length = 0;
  await page.reload();
  await expect.poll(() => page.evaluate(() => {
   const layer = window.dataLayer as ArrayLike<unknown>[] | undefined;
   return layer?.find(item => item[0] === 'consent' && item[1] === 'update')?.[2];
  })).toMatchObject({ analytics_storage: choice === 'Accept all' ? 'granted' : 'denied' });
  await expect(page.locator('.cm')).toBeHidden();
  expect(await cookie()).toBe(saved);
  await expect.poll(() => gtm.length).toBe(choice === 'Accept all' ? 1 : 0);
 });
}
