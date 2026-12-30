// The visitor's decisions on their way to the site's consent log: held by the open page until the log answers.
import type { CookieValue } from 'vanilla-cookieconsent';
import type { ResolvedSite } from './config.js';

type Entry = { eventId: string; consentId: string; variant: string; purposes: string[]; action: 'first' | 'again' | 'change' | 'withdraw' };
/** Answers after which an entry is not sent again: stored, or refused for good. A 403 is also how a firewall answers. */
const FINAL = [204, 400, 409, 413];
/** Not yet answered. One queue and sender per page, however many times the module is set up on it. */
const waiting: string[] = [];
let sending = false;

export function createLog({ logPath, logVariants }: ResolvedSite, page: Window) {
  const post = async (body: string) => page.fetch(logPath!, { method: 'POST', body, keepalive: true });

  /** Oldest first, also what is added meanwhile. After a failure the next choice or the `online` event tries again. */
  const send = async () => {
    if (sending) return;
    sending = true;
    try {
      while (waiting.length && FINAL.includes((await post(waiting[0]!)).status)) waiting.shift();
    } catch { /* offline */ }
    sending = false;
  };

  /** `lang`: the language shown. `leaving`: the page is about to be reloaded, so nothing waits for an answer. */
  const record = (value: CookieValue, action: Entry['action'], lang: string, leaving = false) => {
    try {
      const variant = logVariants?.[lang];
      if (!logPath || !variant) return;
      const eventId = page.crypto.randomUUID?.();
      if (!eventId) return;
      const purposes = value.categories.filter((category) => category !== 'necessary');
      const body = JSON.stringify({ eventId, consentId: value.consentId, variant, purposes, action } satisfies Entry);
      if (leaving) {
        // Retrying older choices in parallel could put them after this one. Leave any request in flight alone.
        waiting.splice(sending ? 1 : 0);
        return void post(body).catch(() => {});
      }
      waiting.push(body);
      void send();
    } catch { /* logging must never interrupt a choice */ }
  };

  return { record, send };
}
