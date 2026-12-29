import type { CookieConsentConfig, CookieValue } from 'vanilla-cookieconsent';
import { withoutSignIn } from './address.js';
import { consentCategories, consentModeUpdate, cookieConsentOptions, cookieDomain, type ResolvedSite } from './config.js';
import { createLog } from './log.js';
import { langKey } from './text.js';

type Page = Window & {
  dataLayer?: unknown[];
  gtag?: (...args: unknown[]) => void;
  fbq?: (...args: unknown[]) => void;
  /** True once the module has started GTM; the event `visitor-prefs:gtm` is sent on window at the same moment. */
  visitorPrefsGtm?: boolean;
  ttq?: { grantConsent?: () => void; revokeConsent?: () => void };
  /** Set by gtm.js, one entry per running container. */
  google_tag_manager?: Record<string, unknown>;
  /** Umami calls it by name before it sends (`data-before-send`, Umami 2.18+). */
  visitorPrefsAddress?: (type: string, payload?: Record<string, unknown>) => unknown;
};
type Saved = Pick<CookieValue, 'categories' | 'consentId' | 'expirationTime'>;
type Decision = { cookie: CookieValue; changedCategories?: string[] };

/** How long the page's own gateway path may take before the container comes from Google instead. */
const GTM_PATH_TIMEOUT_MS = 3000;
/** How often GTM looks again while the address still holds a sign-in parameter. */
const ADDRESS_CHECK_MS = 500;

export function createConsent(site: ResolvedSite, page: Page) {
  const { cookie, forgetPath, gtmId, gtmPath, sourceBrand, umami } = site;
  const { document } = page;
  const { hostname, protocol } = page.location;
  const { shared, domain } = cookieDomain(site, hostname);
  let gtmRequested = false;
  let addressWait: number | undefined;
  const log = createLog(site, page);
  let shownLang = ''; // of the text the visitor is shown

  const addScript = (src: string) => {
    const script = Object.assign(document.createElement('script'), { async: true, src });
    return document.head.appendChild(script);
  };

  /** Umami, and Consent Mode v2 with everything denied until the visitor opts in: both before any tag and without consent. */
  const start = () => {
    if (site.logPath) {
      page.addEventListener('online', log.send);
      log.send();
    }
    if (umami) {
      page.visitorPrefsAddress = (_type, payload) => {
        for (const key of ['url', 'referrer']) {
          const address = payload?.[key];
          if (typeof address === 'string') payload![key] = withoutSignIn(address);
        }
        return payload;
      };
      const script = Object.assign(document.createElement('script'), { defer: true, src: umami.src });
      script.dataset.websiteId = umami.websiteId;
      script.dataset.domains = umami.domains ?? hostname;
      script.dataset.beforeSend = 'visitorPrefsAddress';
      document.head.appendChild(script);
    }
    if (!site.tools.length) return;
    const dataLayer = (page.dataLayer ??= []);
    page.gtag = function () { dataLayer.push(arguments); }; // GTM reads the raw `arguments` object
    page.gtag('consent', 'default', {
      ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied',
      functionality_storage: 'granted', personalization_storage: 'denied', security_storage: 'granted', wait_for_update: 500,
    });
    if (sourceBrand) dataLayer.push({ source_brand: sourceBrand });
  };

  /**
   * The page's own path first, `fallBack` when it fails. A script that was added runs whenever it arrives, so the path is fetched as
   * a preload, which runs nothing: only an answer in time becomes a script, and a late one cannot start a second container.
   */
  const loadFromPath = (src: string, fallBack: () => void) => {
    const preload = Object.assign(document.createElement('link'), { rel: 'preload', as: 'script', href: src });
    const timer = page.setTimeout(() => {
      preload.onload = preload.onerror = null;
      preload.remove();
      fallBack();
    }, GTM_PATH_TIMEOUT_MS);
    preload.onerror = () => { page.clearTimeout(timer); fallBack(); };
    preload.onload = () => {
      page.clearTimeout(timer);
      const script = addScript(src);
      script.onerror = fallBack;
      // An answer with status 200 need not be the container (a site's own page): the container names itself when it runs.
      script.onload = () => { if (!page.google_tag_manager?.[gtmId!]) fallBack(); };
    };
    document.head.appendChild(preload);
  };
  const stopWaiting = () => {
    page.clearTimeout(addressWait);
    addressWait = undefined;
  };
  /** GTM's tags send the address as it is, and only the application may change it: GTM starts once the application has. */
  const loadGtm = () => {
    if (!gtmId || gtmRequested) return;
    stopWaiting();
    if (withoutSignIn(page.location.href) !== page.location.href) {
      addressWait = page.setTimeout(loadGtm, ADDRESS_CHECK_MS);
      return;
    }
    // Tags also send the previous address, which can no longer be changed: this page view gets a copy without the parameters.
    const previous = withoutSignIn(document.referrer);
    if (previous !== document.referrer) try {
      Object.defineProperty(document, 'referrer', { value: previous, configurable: true });
    } catch { return; } // no GTM rather than one that sends the key
    gtmRequested = true;
    page.dataLayer?.push({ 'gtm.start': Date.now(), event: 'gtm.js' });
    // The signal for a page that holds its own events until GTM runs (see README): the flag first, for scripts that start later.
    page.visitorPrefsGtm = true;
    page.dispatchEvent(new Event('visitor-prefs:gtm'));
    const fromGoogle = () => { addScript(`https://www.googletagmanager.com/gtm.js?id=${gtmId}`); };
    if (gtmPath) loadFromPath(`${gtmPath}?id=${gtmId}`, fromGoogle);
    else fromGoogle();
  };

  const save = (value: CookieValue) => {
    if (cookie.storageKey) try { page.localStorage.setItem(cookie.storageKey, JSON.stringify(value)); } catch { /* storage disabled */ }
  };
  const pixel = (granted: boolean) => {
    page.fbq?.('consent', granted ? 'grant' : 'revoke');
    if (granted) page.ttq?.grantConsent?.(); else page.ttq?.revokeConsent?.();
  };

  /**
   * A refusal owes the server a request that expires its cookies, out of reach of scripts. The debt stays until the server says 204,
   * and is paid only from apply(), where no tag of a refused category runs: a late answer of one would set the cookies again.
   */
  const debt = `${cookie.name}_forget`;
  const owe = () => { if (forgetPath) try { page.localStorage.setItem(debt, '1'); } catch { /* storage disabled */ } };
  const forget = (accepted: string[]) => {
    try {
      if (!forgetPath || !page.localStorage.getItem(debt)) return;
      const refused = consentCategories(site).filter((category) => !accepted.includes(category));
      const paid = () => page.localStorage.removeItem(debt);
      if (!refused.length) return paid();
      // keepalive: it also arrives when the visitor leaves at once.
      page.fetch(`${forgetPath}?${refused.join('&')}`, { method: 'POST', keepalive: true }).then((answer) => { if (answer.status === 204) paid(); }, () => {});
    } catch { /* storage disabled */ }
  };

  /** `cookieconsent_change` is the trigger of the Pixel tag in the containers: it follows the Consent Mode update, before gtm.js. */
  const apply = ({ cookie: value }: Decision) => {
    const categories = value.categories ?? [];
    save(value);
    pixel(categories.includes('marketing'));
    page.gtag?.('consent', 'update', consentModeUpdate(categories));
    (page.dataLayer ??= []).push({ event: 'cookieconsent_change', cookie_categories: categories, ...(sourceBrand && { source_brand: sourceBrand }) });
    forget(categories);
    if (categories.some((category) => category !== 'necessary')) loadGtm();
    else stopWaiting();
  };

  /**
   * Nothing leaves this page any more: a policy added now stops requests, beacons and images, also those made while the page is left,
   * and frames that could send for the page (the measurement server's) are removed. Only for a page that is about to be reloaded.
   */
  const silencePage = () => {
    document.querySelectorAll('iframe').forEach((frame) => frame.remove());
    const policy = Object.assign(document.createElement('meta'), { httpEquiv: 'Content-Security-Policy', content: "connect-src 'none'; img-src 'none'; script-src 'none'; frame-src 'none'; form-action 'none'" });
    policy.dataset.tsaSilence = ''; // marks the module's own policy for external page checkers
    document.head.appendChild(policy);
  };
  // Tags that already run cannot be unloaded, a repeated trigger starts the Pixel twice and GA4 misses a consent given late:
  // a change while they run denies what was withdrawn and reloads, and the fresh page applies the new decision once.
  const change = (event: Decision) => {
    const { categories } = event.cookie;
    const withdrawn = event.changedCategories?.some((category) => !categories.includes(category));
    if (withdrawn) owe();
    // Kept before anything silences or reloads the page.
    log.record(event.cookie, withdrawn ? 'withdraw' : 'change', shownLang);
    if (!gtmRequested) {
      apply(event);
      return void log.send();
    }
    // Before the tags hear of a withdrawal: they would answer it with a Consent Mode ping, and send more as the page is left.
    if (withdrawn) {
      silencePage();
      pixel(false);
    }
    save(event.cookie);
    page.gtag?.('consent', 'update', consentModeUpdate(categories));
    page.location.reload();
  };

  /**
   * The Pixel reports button clicks on its own (SubscribedButtonClick), also the one that withdraws consent. It is paused for a
   * click on the consent manager and resumed only if marketing is still accepted after that click.
   */
  const pausePixelOnClicks = (marketingAccepted: () => boolean) => {
    page.addEventListener('click', (event) => {
      if (!page.fbq || !(event.target as Element | null)?.closest?.('#cc-main')) return;
      page.fbq('consent', 'revoke');
      page.setTimeout(() => { if (marketingAccepted()) page.fbq!('consent', 'grant'); });
    }, { capture: true });
  };

  /**
   * Safari keeps localStorage longer than script-set cookies; put the same decision back unchanged. Under a shared domain only a
   * refusal of everything comes back: this host's storage cannot know what was decided later on another one.
   */
  const restore = () => {
    if (!cookie.storageKey || document.cookie.includes(`${cookie.name}=`)) return;
    let raw: string | null = null;
    let saved: Saved | undefined;
    try { raw = page.localStorage.getItem(cookie.storageKey); saved = JSON.parse(raw ?? 'null'); } catch { /* unreadable */ }
    if (!raw) return;
    if (!Array.isArray(saved?.categories) || !saved.consentId || !(saved.expirationTime > Date.now())
      || (shared && saved.categories.some((category) => category !== 'necessary'))) {
      try { page.localStorage.removeItem(cookie.storageKey); } catch { /* storage disabled */ }
      return;
    }
    document.cookie = `${cookie.name}=${encodeURIComponent(JSON.stringify(saved))}; expires=${new Date(saved.expirationTime).toUTCString()}; Path=/; SameSite=Lax`
      + (hostname.includes('.') ? `; Domain=${domain}` : '') + (protocol === 'https:' ? '; Secure' : '');
  };

  // onConsent also fires with the first decision (together with onFirstConsent), so it and onChange cover every decision once.
  const options = (): CookieConsentConfig => {
    const config = cookieConsentOptions(site, hostname, document.documentElement.lang);
    // The module's own text has two languages; any other one reads as langKey says.
    shownLang = site.translations ? config.language.default : langKey(config.language.default);
    // Match CookieConsent's revisionMessage check at startup, before a choice replaces the cookie.
    let again = false;
    if (site.logPath) try {
      const raw = document.cookie.match(new RegExp(`(?:^|;)\\s*${cookie.name}\\s*=\\s*([^;]+)`))?.[1];
      if (raw) {
        const { consentId, revision } = JSON.parse(decodeURIComponent(raw));
        again = typeof consentId === 'string' && !!consentId && revision !== config.revision;
      }
    } catch { /* unreadable cookie */ }
    const first = ({ cookie: value }: Decision) => {
      owe();
      log.record(value, again ? 'again' : 'first', shownLang);
      log.send();
    };
    return {
      ...config,
      ...((forgetPath || site.logPath) && { onFirstConsent: first }), // before onConsent; with everything accepted apply() clears the debt
      onConsent: apply,
      onChange: change,
    };
  };

  return { start, restore, options, pausePixelOnClicks };
}
