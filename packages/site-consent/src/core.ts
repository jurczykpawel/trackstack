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
const optional = (categories?: string[]) => !!categories?.some((category) => category !== 'necessary');

export function createConsent(site: ResolvedSite, page: Page) {
  const { cookie, forgetPath, gtmId, gtmPath, sourceBrand, umami } = site;
  const { document } = page;
  const { hostname, protocol } = page.location;
  const { shared, domain } = cookieDomain(site, hostname);
  let gtmRequested = false;
  let cancelLoad: (() => void) | undefined;
  let delayed = false;
  const decisions: unknown[][] = [];
  const log = createLog(site, page);
  let shownLang = ''; // of the text the visitor is shown
  let choice = ''; // consent ID of the decision made

  const addScript = (src: string) => {
    const script = Object.assign(document.createElement('script'), { async: true, src });
    return document.head.appendChild(script);
  };

  /** Umami, and Consent Mode v2 with everything denied until the visitor opts in: both before any tag and without consent. */
  const start = () => {
    // Modules before 0.6.0 kept unsent entries of the log here.
    try { for (const key of Object.keys(page.localStorage)) if (key.startsWith('visitor-prefs-log:')) page.localStorage.removeItem(key); } catch { /* storage disabled */ }
    if (site.logPath) page.addEventListener('online', log.send);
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
  const loadFromPath = (src: string, ready: () => void, fallBack: () => void) => {
    const preload = Object.assign(document.createElement('link'), { rel: 'preload', as: 'script', href: src });
    const drop = () => {
      page.clearTimeout(timer);
      preload.onload = preload.onerror = null;
      preload.remove();
    };
    const timer = page.setTimeout(() => { drop(); fallBack(); }, GTM_PATH_TIMEOUT_MS);
    preload.onerror = () => { page.clearTimeout(timer); fallBack(); };
    preload.onload = () => { page.clearTimeout(timer); ready(); };
    document.head.appendChild(preload);
    return drop;
  };

  const loadGtm = () => {
    if (!gtmId || gtmRequested || cancelLoad) return;
    let timer: number | undefined;
    let dropPreload: (() => void) | undefined;
    const cancel = () => {
      page.clearTimeout(timer);
      dropPreload?.();
      cancelLoad = undefined;
    };
    cancelLoad = cancel;
    const whenClean = (run: () => void) => {
      if (cancelLoad !== cancel) return; // a late preload after withdrawal
      if (withoutSignIn(page.location.href) === page.location.href) return run();
      delayed = true;
      timer = page.setTimeout(() => whenClean(run), ADDRESS_CHECK_MS);
    };
    const google = `https://www.googletagmanager.com/gtm.js?id=${gtmId}`;
    const fromGoogle = () => insert(google);
    const insert = (src: string) => whenClean(() => {
      if (!gtmRequested) {
        // Tags also send the previous address. Only this page view gets a copy without the parameters.
        const previous = withoutSignIn(document.referrer);
        if (previous !== document.referrer) try {
          Object.defineProperty(document, 'referrer', { value: previous, configurable: true });
        } catch { return cancel(); }
        // GTM replays the queue in order. Discard only our superseded decisions, never the page's events.
        const layer = page.dataLayer!;
        if (delayed) for (const entry of decisions.slice(0, -1).flat()) {
          const index = layer.indexOf(entry);
          if (index >= 0) layer.splice(index, 1);
        }
        decisions.length = 0;
        layer.push({ 'gtm.start': Date.now(), event: 'gtm.js' });
      }
      const script = addScript(src);
      if (src !== google) {
        script.onerror = fromGoogle;
        // A 200 response may be the site's own page. The container names itself when it runs.
        script.onload = () => { if (!page.google_tag_manager?.[gtmId]) fromGoogle(); };
      }
      if (gtmRequested) return;
      gtmRequested = true;
      page.visitorPrefsGtm = true;
      page.dispatchEvent(new Event('visitor-prefs:gtm'));
    });
    if (!gtmPath) return fromGoogle();
    const src = `${gtmPath}?id=${gtmId}`;
    whenClean(() => { dropPreload = loadFromPath(src, () => insert(src), fromGoogle); });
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
    choice = value.consentId;
    save(value);
    pixel(categories.includes('marketing'));
    const layer = (page.dataLayer ??= []);
    const start = layer.length;
    page.gtag?.('consent', 'update', consentModeUpdate(categories));
    layer.push({ event: 'cookieconsent_change', cookie_categories: categories, ...(sourceBrand && { source_brand: sourceBrand }) });
    if (gtmId && !gtmRequested) {
      delayed ||= !!cancelLoad;
      decisions.push(layer.slice(start));
    }
    forget(categories);
    if (optional(categories)) loadGtm();
    else cancelLoad?.();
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
    // Sent before anything silences or reloads the page.
    log.record(event.cookie, withdrawn ? 'withdraw' : 'change', shownLang, gtmRequested);
    if (!gtmRequested) return apply(event);
    cancelLoad?.(); // no pending fallback on a page about to reload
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

  /** With a log the settings name the visitor's choice, to quote to the site's owner. Not a part of the archived text. */
  const showNumber = ({ modalName }: { modalName: string }) => {
    const body = modalName === 'preferencesModal' && choice && document.querySelector('#cc-main .pm__body');
    if (!body) return;
    const line = body.querySelector<HTMLElement>('[data-tsa-choice]') ?? body.appendChild(document.createElement('p'));
    line.dataset.tsaChoice = '';
    line.style.cssText = 'padding:1em 1.3em;overflow-wrap:anywhere';
    const lang = site.lang || document.documentElement.lang || shownLang;
    line.textContent = `${lang.toLowerCase().split('-')[0] === 'pl' ? 'Numer Twojego wyboru' : 'Your choice number'}: ${choice}`;
  };

  // onConsent also fires with the first decision (together with onFirstConsent), so it and onChange cover every decision once.
  const options = (): CookieConsentConfig => {
    const config = cookieConsentOptions(site, hostname, document.documentElement.lang);
    // The module's own text has two languages; any other one reads as langKey says.
    shownLang = site.translations ? config.language.default : langKey(config.language.default);
    const previous = () => {
      try {
        const raw = document.cookie.match(new RegExp(`(?:^|;)\\s*${cookie.name}\\s*=\\s*([^;]+)`))?.[1];
        if (!raw) return;
        const { consentId, revision, categories } = JSON.parse(decodeURIComponent(raw));
        if (typeof consentId === 'string' && consentId) return { consentId, revision, accepted: Array.isArray(categories) && optional(categories) };
      } catch { /* unreadable cookie */ }
    };
    // The revision message is fixed at startup, but another tab can change the choice before this click.
    const initial = site.logPath ? previous() : undefined;
    const again = initial && initial.revision !== config.revision;
    let before = initial;
    if (site.logPath) page.addEventListener('click', (event) => {
      if (!choice && (event.target as Element | null)?.closest?.('#cc-main button')) before = previous();
    }, { capture: true }); // onFirstConsent runs after CookieConsent replaces the cookie
    const first = ({ cookie: value }: Decision) => {
      owe();
      // A refusal is logged only when it takes back an acceptance: on a first visit one made in another tab, under that tab's number.
      const refused = !optional(value.categories);
      if (refused && !before?.accepted) return;
      if (refused && !again) log.record({ ...value, consentId: before!.consentId }, 'withdraw', shownLang);
      else log.record(value, again ? 'again' : 'first', shownLang);
    };
    return {
      ...config,
      ...((forgetPath || site.logPath) && { onFirstConsent: first }), // before onConsent; with everything accepted apply() clears the debt
      onConsent: apply,
      onChange: change,
      ...(site.logPath && { onModalShow: showNumber }),
    };
  };

  return { start, restore, options, pausePixelOnClicks };
}
