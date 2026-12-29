import { acceptedCategory, run, showPreferences } from 'vanilla-cookieconsent';
import type { ResolvedSite } from './config.js';
import { createConsent } from './core.js';

/** Set on <html> by the library while the banner or the settings are open. */
const STATE_CLASSES = ['show--consent', 'show--preferences', 'disable--interaction'];

/** `styles`: the banner CSS (the library's, plus the site's own when it has them); the entry that bundles the CSS passes it in. */
export async function initVisitorPrefs(site: ResolvedSite, styles: string) {
  const consent = createConsent(site, window);
  consent.pausePixelOnClicks(() => acceptedCategory('marketing'));
  const style = document.head.appendChild(Object.assign(document.createElement('style'), { textContent: styles }));
  consent.restore();
  await run(consent.options());
  // Astro's <ClientRouter /> takes the next page's <html> attributes, head and `body`: put back the library's state classes, the CSS and #cc-main.
  const main = document.getElementById('cc-main');
  if (!main) return;
  const root = document.documentElement;
  let state: string[] = [];
  document.addEventListener('astro:before-swap', () => { state = STATE_CLASSES.filter((name) => root.classList.contains(name)); });
  document.addEventListener('astro:after-swap', () => {
    root.classList.add(...state);
    if (!style.isConnected) document.head.appendChild(style);
    if (!main.isConnected) document.body.appendChild(main);
  });
}

export const showVisitorPrefs = () => showPreferences();
