import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { withSettings } from '../cookiestack-edge/src/compose.js';

// The served file as a host gets it: the released module with the settings and the theme built in.
const { moduleVersion } = JSON.parse(readFileSync('test/fixtures/client/instance.json', 'utf8')) as { moduleVersion: string };
const settings = { sourceBrand: 'example', gtmId: 'GTM-TEST123', tools: ['ga4'], sgtmOrigins: [], policyHref: '/privacy', lang: 'en', cookie: { name: 'ex_consent' }, theme: { accent: '#1b2a6b', radius: 12 } };
const released = readFileSync(`cookiestack-edge/versions/${moduleVersion}.txt`, 'utf8');

/** Opens a page with the served file in <head>; `own` is the page's banner CSS, written after the script. */
async function accept(page: Page, own?: string, site = settings) {
  const served = withSettings(released, site, ['127.0.0.1']);
  const block = own ? `<script type="application/json" id="visitor-prefs-styles">${JSON.stringify(own)}</script>` : '';
  await page.addInitScript(() => Object.defineProperty(navigator, 'webdriver', { get: () => false })); // the library hides the banner from automated browsers
  await page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/_c/consent.js') return route.fulfill({ contentType: 'text/javascript', body: served });
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en"><head><script src="/_c/consent.js"></script>${block}</head><body>shop</body></html>` });
    return route.abort();
  });
  await page.goto('/');
  const button = page.getByRole('button', { name: 'Accept all' });
  await expect(button).toBeVisible();
  return () => button.evaluate((node) => { const { backgroundColor, color, borderTopLeftRadius } = getComputedStyle(node); return { backgroundColor, color, borderTopLeftRadius }; });
}

test('the banner takes the accent of the theme with readable text', async ({ page }) => {
  const look = await accept(page);
  await expect.poll(look).toEqual({ backgroundColor: 'rgb(27, 42, 107)', color: 'rgb(255, 255, 255)', borderTopLeftRadius: '12px' });
});

for (const selector of ['#cc-main', ':root']) {
  test(`the page's own ${selector} rules win over the theme`, async ({ page }) => {
    const look = await accept(page, `${selector}{--cc-btn-primary-bg:#ff0000}`);
    await expect.poll(look).toEqual({ backgroundColor: 'rgb(255, 0, 0)', color: 'rgb(255, 255, 255)', borderTopLeftRadius: '12px' });
  });
}

test('@J04 the banner and the settings fit a narrow phone screen', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await accept(page, undefined, { ...settings, tools: ['ga4', 'meta-pixel'] });
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  for (const name of ['Accept all', 'Necessary only', 'Settings']) await expect(page.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 });
  expect(await fits()).toBe(true);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = page.locator('#cc-main .pm');
  for (const name of ['Accept all', 'Necessary only', 'Save choice']) await expect(dialog.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 });
  const sections = dialog.locator('.pm__section--toggle');
  await expect(sections).toHaveCount(3);
  for (const title of await sections.locator('.pm__section-title').all()) await title.click();
  for (const description of await sections.locator('.pm__section-desc').all()) {
    await description.scrollIntoViewIfNeeded();
    await expect(description).toBeInViewport();
    expect(await description.evaluate((node) => {
      const { left, right } = node.getBoundingClientRect();
      return left >= 0 && right <= innerWidth && node.scrollWidth <= node.clientWidth;
    })).toBe(true);
  }
  const boxes = await sections.evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().toJSON()));
  for (let i = 1; i < boxes.length; i++) expect(boxes[i].y).toBeGreaterThanOrEqual(boxes[i - 1].y + boxes[i - 1].height - 1);
  expect(await fits()).toBe(true);
});
