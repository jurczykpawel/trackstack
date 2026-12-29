import { test, expect, type Page } from '@playwright/test';
import { build } from 'esbuild';

const config = { sourceBrand: 'example', gtmId: 'GTM-TEST123', tools: ['ga4'], sgtmOrigins: [], umami: { websiteId: '00000000-0000-4000-8000-000000000000', src: 'https://stats.example.org/script.js' }, cookie: { name: 'ex_consent' }, policyHref: '/privacy' };
// Like Umami: the function named in data-before-send gets the payload, and what it returns is sent.
const umami = `const name = document.currentScript.dataset.beforeSend;
const payload = { url: location.href, referrer: location.href };
const sent = typeof window[name] === 'function' ? window[name]('event', payload) : payload;
fetch('/collect', { method: 'POST', body: JSON.stringify(sent) });`;
const gtm = `window.google_tag_manager = { 'GTM-TEST123': {} }; (window.gtmSaw ??= []).push(location.href); (window.gtmSawBefore ??= []).push(document.referrer);`;
// The application reads its key from the address after it has started, and only then removes it.
const app = `addEventListener('load', () => setTimeout(() => {
 window.appRead = new URLSearchParams(location.hash.slice(1)).get('access_token');
 history.replaceState(null, '', location.pathname);
}, 1500));`;

let bundle = '';
test.beforeAll(async () => {
  const out = await build({ entryPoints: ['packages/site-consent/src/script.ts'], bundle: true, write: false, format: 'iife', target: 'es2022', loader: { '.css': 'text' }, logOverride: { 'ignored-bare-import': 'silent' } });
  bundle = out.outputFiles[0]!.text;
});

/** The page at `/` and `/next`, the module and both services; returns what Umami would send. */
async function serve(page: Page) {
  const html = `<!doctype html><html lang="en"><head><script type="application/json" id="visitor-prefs-config">${JSON.stringify(config)}</script><script src="/visitor-prefs.js"></script><script>${app}</script></head><body><a href="/next">go</a></body></html>`;
  const sent: string[] = [];
  await page.addInitScript(() => Object.defineProperty(navigator, 'webdriver', { get: () => false })); // the library hides the banner from automated browsers
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    const script = (body: string) => route.fulfill({ contentType: 'text/javascript', body });
    if (url.pathname === '/visitor-prefs.js') return script(bundle);
    if (url.pathname === '/script.js') return script(umami);
    if (url.pathname === '/gtm.js') return script(gtm);
    if (url.pathname === '/collect') { sent.push(route.request().postData()!); return route.fulfill({ status: 204 }); }
    if (url.pathname === '/' || url.pathname === '/next') return route.fulfill({ contentType: 'text/html', body: html });
    return route.abort();
  });
  return sent;
}
const seen = (page: Page, name: 'gtmSaw' | 'gtmSawBefore') => page.evaluate((key) => (window as unknown as Record<string, string[] | undefined>)[key] ?? [], name);

test('sign-in parameters leave the page to no service', async ({ page }) => {
  const sent = await serve(page);
  await page.goto('http://127.0.0.1:44327/#access_token=invented&type=recovery');
  await page.getByRole('button', { name: 'Accept all' }).click();
  expect(await seen(page, 'gtmSaw')).toEqual([]);
  await expect.poll(() => seen(page, 'gtmSaw')).toEqual(['http://127.0.0.1:44327/']);
  expect(await page.evaluate(() => (window as { appRead?: string }).appRead)).toBe('invented');
  await expect.poll(() => sent.map((body) => JSON.parse(body))).toEqual([{ url: 'http://127.0.0.1:44327/#type=recovery', referrer: 'http://127.0.0.1:44327/#type=recovery' }]);
});

test('the previous page\'s sign-in parameters reach no tag', async ({ page }) => {
  await serve(page);
  await page.goto('http://127.0.0.1:44327/?token_hash=invented&utm=1');
  await page.getByRole('button', { name: 'Accept all' }).click();
  await page.getByRole('link', { name: 'go' }).click();
  await expect.poll(() => seen(page, 'gtmSawBefore')).toEqual(['http://127.0.0.1:44327/?utm=1']);
});
