// The visitor's decisions on their way to the site's consent log: kept in the browser until the log answers.
import type { CookieValue } from 'vanilla-cookieconsent';
import type { ResolvedSite } from './config.js';

type Entry = { eventId: string; consentId: string; variant: string; purposes: string[]; action: 'first' | 'again' | 'change' | 'withdraw' };
/** Answers after which an entry leaves the queue: stored, or refused for good. A 403 is also how a firewall answers. */
const FINAL = [204, 400, 409, 413];
const LIMIT = 50;
const PREFIX = 'visitor-prefs-log:';
/** One sender per page, however many times the module is set up on it. */
let sending = false;

export function createLog({ logPath, logVariants }: ResolvedSite, page: Window) {
  const queue = () => {
    const keys = Object.keys(page.localStorage).filter((key) => key.startsWith(PREFIX)).sort();
    for (const key of keys.slice(0, -LIMIT)) page.localStorage.removeItem(key);
    return keys.slice(-LIMIT);
  };
  const post = async (body: string) => page.fetch(logPath!, { method: 'POST', body, keepalive: true });

  /** Oldest first, also what is added meanwhile. Without network or storage the next page or the `online` event tries again. */
  const send = async () => {
    if (!logPath || sending) return;
    sending = true;
    try {
      const tried = new Set<string>();
      for (;;) {
        const key = queue().find((key) => !tried.has(key));
        if (!key) break;
        tried.add(key);
        const body = page.localStorage.getItem(key);
        if (body === null) continue;
        const { status } = await post(body);
        if (FINAL.includes(status)) page.localStorage.removeItem(key);
        else if (status !== 503) break;
      }
    } catch { /* offline or storage disabled */ }
    sending = false;
  };

  /** `lang`: the language the visitor was shown. It never gets in the way of the choice. */
  const record = (value: CookieValue, action: Entry['action'], lang: string) => {
    try {
      const variant = logVariants?.[lang];
      if (!logPath || !variant) return;
      const eventId = page.crypto.randomUUID?.();
      if (!eventId) return;
      const purposes = value.categories.filter((category) => category !== 'necessary');
      const body = JSON.stringify({ eventId, consentId: value.consentId, variant, purposes, action } satisfies Entry);
      try { page.localStorage.setItem(`${PREFIX}${Date.now()}:${eventId}`, body); }
      catch { return void post(body).catch(() => {}); }
      queue();
    } catch { /* logging must never interrupt a choice */ }
  };

  return { record, send };
}
