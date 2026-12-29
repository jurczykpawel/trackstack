# site-consent

One consent module for every site: Consent Mode v2 defaults before any tag, cookieless Umami on every visit, the vanilla-cookieconsent banner (pinned to 3.3.1) loaded after `load`/idle, and the GTM web container loaded at most once, only after analytics or marketing consent. The same config also yields the site's Content-Security-Policy parts, so a strict policy needs no `unsafe-inline`. Fix it here once and every site gets the fix with the same command.

## Changes

- **0.5.1:** sign-in parameters in the page address (`access_token`, `refresh_token`, `id_token`, `provider_token`, `provider_refresh_token`, `token_hash`, `token`, and `code` next to `state`) are removed from what Umami sends, GTM starts only once the address no longer holds them, and the tags read the previous page's address (`document.referrer`) without them. The Umami part needs Umami 2.18 or newer; an older tracker ignores it and sends the address as it is.
- **0.5.0:** consent log in the module, off until a server gives `logPath` and `logVariants`. Details: [Consent log](#consent-log).
- **0.4.3:** a refusal or withdrawal also removes the cookies of the measurement server (`FPID`, `FPLC` with analytics, `_gtmeec` with marketing). They are HttpOnly, so the module posts to `forgetPath`, which only cookiestack-edge sets in the file it serves; without it nothing changes.
- **0.4.2:** with Astro's `<ClientRouter />` the banner keeps its styles and stays open after navigation; a page without the config block starts nothing and logs nothing.
- **0.4.1:** under a shared `cookie.domain` a consent stored in localStorage is no longer put back after its cookie is gone; the banner asks. A stored refusal of everything, and a site without `cookie.domain`, work as before.
- **0.4.0 (breaking):** the module has no default servers. `sgtmOrigins` is required with `tools` (`[]` = no measurement server) and `umami.src` with `umami.websiteId`. A config without them is rejected: the build fails, the plain script logs `not started` and sends nothing. Name your servers before you vendor this version.

## Add it to an Astro site

1. The site depends on `astro` and `vanilla-cookieconsent` 3.3.1.
2. From this repo: `npm run vendor -- <site directory>`. It copies the module into `<site>/src/vendor/site-consent/` with the version and checksum in every file header and in `VERSION`. That folder is generated: change the source here and run the command again.
3. Create `<site>/src/consent.ts`; the layout and `astro.config.mjs` both import it:

```ts
import type { SiteConsentConfig } from './vendor/site-consent/config';

export const consent: SiteConsentConfig = {
  gtmId: process.env.PUBLIC_GTM_ID,        // without it (or GTM-XXXXXXX) nothing loads and there is no banner
  tools: ['ga4', 'meta-pixel'],            // what the container loads: ga4, meta-pixel, tiktok-pixel; the banner names exactly these
  gtmPath: '/x1y2/',                       // optional first-party Google tag gateway directory (id is appended)
  sgtmOrigins: ['https://t.example.org'],  // required with tools; [] = tags talk to Google directly
  umami: { websiteId: '00000000-0000-4000-8000-000000000000', src: 'https://stats.example.org/script.js', domains: 'example.org,www.example.org' },
  sourceBrand: 'example',
  cookie: { name: 'example_consent', days: 365, domain: 'example.org', storageKey: 'example_cc_v1' },
  policyHref: '/privacy',
};
```

4. In the layout, as early in `<head>` as possible: `import VisitorPrefs from '../vendor/site-consent/VisitorPrefs.astro'` and `<VisitorPrefs site={consent} />`. On a development host wrap it in a condition if you do not want a banner there.
5. A footer link `<a href="#cookie-preferences" data-cc="show-preferences">…</a>` opens the settings (`consentLinkLabel(lang)` from `text.ts` gives its label).
   With Astro's `<ClientRouter />` the banner and this link keep working after navigation: the module puts the library's `#cc-main`, the banner CSS and the open/closed state on `<html>` back on `astro:after-swap`.
6. Theme the banner with the library's `#cc-main { --cc-… }` variables, or with your own CSS: `<VisitorPrefs site={consent} styles={css} />` adds it after the library's (a page without `styles` is unchanged); the plain script reads the same `<script type="application/json" id="visitor-prefs-styles">"…css…"</script>` block.
7. In `astro.config.mjs` (Node loads the vendored `csp.ts` as it is): merge `consentCspSources(consent)` into the policy, add `inlineScriptHashes(html)` of every built page, and for a container with Custom HTML tags (the Meta Pixel) add `(await resolveGtmHashes({ gtmId, snapshotFile })).hashes`; commit the `gtm-hashes.json` it writes. The component writes the config as a JSON data block, not code, so it needs no hash.

The build fails with a list of invalid fields when the config is wrong. Language: `lang` if given, else `<html lang>`; unknown languages read Polish in the generated text.

### Own events held until GTM runs

An event pushed to `dataLayer` before `gtm.js` runs fires the Meta and TikTok tags before their base code, so they send nothing. A page that queues its own events until GTM starts gets a signal for that moment: the module sets `window.visitorPrefsGtm = true` and then dispatches `visitor-prefs:gtm` on `window`, once, right after `gtm.js` is queued (never when consent is denied). The flag covers a script that starts later:

```js
const flush = () => queue.splice(0).forEach((event) => dataLayer.push(event));
if (window.visitorPrefsGtm) flush(); else window.addEventListener('visitor-prefs:gtm', flush, { once: true });
```

## Plain script (WooCommerce, static sites)

`npm run build`, then `npm run vendor -- <dir> --script` copies one file, `visitor-prefs.js` (about 24 kB gzip, banner CSS included, version and checksum in its header). Put the config and the file as early in `<head>` as possible, the script synchronous (no `defer`/`async`):

```html
<script type="application/json" id="visitor-prefs-config">{"sourceBrand":"example","gtmId":"GTM-XXXXXXX","tools":["ga4"],"sgtmOrigins":[],"policyHref":"/privacy","cookie":{"name":"example_consent"}}</script>
<script src="/assets/visitor-prefs.js"></script>
```

The JSON has the same fields as `SiteConsentConfig` and is validated the same way; an invalid config logs `[visitor-prefs] not started: …` in the console and loads nothing. No `unsafe-eval` is needed. Next.js is not supported; use the plain script.

## Config rules

- `cookie.days` defaults to 182 and `cookie.name` to `cc_cookie`.
- The consent revision is derived from the version of the built-in text, your `revision` and the set of `tools`; a change asks visitors again. With your own `translations` (which replace the generated text) the built-in text version does not count, so raise `revision` when your texts change materially.

## What each site gets

- **Before a decision and after a rejection:** no request to GTM, Meta or other consented tags; Umami counts the visit.
- **First acceptance without reload:** GTM loads at once, `cookieconsent_change` with `cookie_categories` and `source_brand` is pushed exactly once; it is pushed again on every later page load with consent and on every change before tags run.
- **Sign-in parameters in the address:** the names listed under 0.5.1, after `?` or `#`, in any letter case and only as a whole name. The module never changes the page's address: the application reads its key and removes it as before. Umami (2.18+) gets `url` and `referrer` without these parameters, everything else unchanged, through `data-before-send` (`window.visitorPrefsAddress`). With consent, GTM checks every 500 ms and starts once the address is clean; if it never is, GTM does not start on that page view. A withdrawal ends the wait. The signal `visitor-prefs:gtm` comes with the real start. The previous page's address can hold them too, and GA4 and Meta send it: just before GTM starts, the module covers `document.referrer` on that page view with a copy without them (scripts that read it later get the same copy), with no wait; an address without them is left untouched, and if covering fails GTM does not start.
- **Gateway path:** `gtmPath` is preloaded (3 s limit) and becomes the container only when it answers and names itself in `google_tag_manager`; otherwise the container comes from Google, once.
- **Change while tags run:** a withdrawal denies the Consent Mode signals, calls `fbq('consent','revoke')` and TikTok `revokeConsent`, silences the page with a restrictive policy and reloads; an added category reloads. The reloaded page applies the decision once. Clicks inside the banner pause the Pixel meanwhile.
- **Cookies:** withdrawal erases GA, Clarity, Meta and TikTok cookies on the host, every parent domain and the shared `cookie.domain`.
- **Cookies of the measurement server** (file served by cookiestack-edge only): after a first refusal or a withdrawal, `POST <forgetPath>?<refused categories>` expires them. A withdrawal sends it from the reloaded page, when no tag of a refused category runs. Until the answer is 204 the debt is kept in localStorage (`<cookie name>_forget`) and the next page view asks again. Later page views of someone who refused send nothing.
- **`storageKey`:** the decision is copied to localStorage and put back unchanged (same consent ID, revision and expiry) when the cookie disappears, for example after Safari's limit on script-set cookies. An expired or older-format copy is dropped; a changed revision shows the banner again. Under a shared `cookie.domain` only a refusal of everything comes back: localStorage belongs to one host, which cannot know of a later decision on another, so a stored consent (also a partial one) is removed and the banner asks.
- File names and element ids stay neutral (`visitor-prefs`, `VisitorPrefs`), because banner blockers drop URLs and elements named after cookie consent. The data block written by the Astro component carries `data-tsa-consent` and the silencing policy `data-tsa-silence`: markers an external checker can look for.

## Consent log

The log is off by default. [cookiestack-edge](../../cookiestack-edge/README.md#consent-log) sets `logPath` and `logVariants` (language to archived text hash) when the instance enables it. The page can choose `lang`. The policy link comes from the instance.

- Each choice creates a JSON entry `{ eventId, consentId, variant, purposes, action }` before any page silencing or reload. The entry contains no page address or device details.
- The initial action is `first`. It is `again` when the cookie at banner startup has a nonempty string `consentId` and its revision differs from the current revision. This is when Vanilla CookieConsent 3.3.1 substitutes the archived `revisionMessage` for `{{revisionMessage}}` in the description. Otherwise the placeholder becomes empty. Later edits use `withdraw` if the visitor removes any purpose and `change` otherwise.
- Each entry has its own localStorage key (`visitor-prefs-log:<time>:<eventId>`) on this host, independent of the cookie name. The queue keeps the newest 50 entries. Each send tries them oldest first, once each, including new arrivals.
- A 204, 400, 409 or 413 removes the entry. A 503 keeps it and lets the next entry through. A 403, 429 or network failure stops the send. Pending entries keep their IDs for the next page view, choice or `online` event.
- If the browser refuses storage, the module tries once immediately with `keepalive`. A logging failure never interrupts withdrawal.

## Browser acceptance

Check every site in a real browser, on the built site:

1. Before a decision and after rejecting: no requests to GTM, Meta or other consented tags.
2. After accepting: the container loads once, also after a reload.
3. After withdrawing through the settings link: the page reloads, the cookies of the withdrawn category are gone and its requests stop.

Automated Chrome hides the banner unless `navigator.webdriver` is false (library default `hideFromBots`), and Meta skips `HeadlessChrome` user agents.
