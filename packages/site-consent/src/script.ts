import { bootstrap, startVisitorPrefs } from './loader.js';

// Plain-script entry: the config is read from <script type="application/json" id="visitor-prefs-config">; esbuild bundles the CSS as text.
if (typeof window !== 'undefined') {
  bootstrap(window, (site) => startVisitorPrefs(site, () => import('vanilla-cookieconsent/dist/cookieconsent.css').then((css) => css.default)));
}
