// What the repository of a site keeps of its host: the fallback copy of the served file and the settings its build makes the CSP from.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { SiteConsentConfig } from '../../packages/site-consent/src/config.ts';
import { CONSENT_PATH } from '../src/compose.ts';
import { servedFiles, type Instance } from './instance.ts';

const COPY = `public${CONSENT_PATH}`;
const SETTINGS = 'src/trackstack.json';

/** Contents by path in the repository. */
function siteFiles(loaded: Instance, host: string, copy: string) {
  const entry = loaded.entries.find((found) => found.host === host);
  if (!entry) throw new Error(`${host}: not a host of this instance`);
  if (!entry.settings) throw new Error(`${host}: in moduleOnlyHosts, the instance has no settings for it; the page brings its own`);
  // Only what consentCspSources reads: the file may land in a public repository.
  const { gtmId, gtmPath, tools, sgtmOrigins, umami } = entry.settings as SiteConsentConfig;
  const csp = { gtmId, gtmPath, tools, sgtmOrigins, umami: umami && { websiteId: umami.websiteId, src: umami.src } };
  return new Map([[copy, servedFiles(loaded).get(host)!], [SETTINGS, `${JSON.stringify(csp, null, 2)}\n`]]);
}

const differs = (file: string, content: string) => !existsSync(file) || readFileSync(file, 'utf8') !== content;

/** Writes what differs into `repo`; returns the paths written. */
export function sync(loaded: Instance, host: string, repo: string, copy = COPY) {
  const files = siteFiles(loaded, host, copy);
  if (!statSync(repo).isDirectory()) throw new Error(`${repo}: not a directory`);
  const written = [...files].filter(([path, content]) => differs(join(repo, path), content));
  for (const [path, content] of written) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  }
  return written.map(([path]) => path);
}

/** The paths that `sync` would write. `target` is the repository of the site or the copy itself. */
export function outdated(loaded: Instance, host: string, target: string, copy = COPY) {
  const files = siteFiles(loaded, host, copy);
  if (!statSync(target).isDirectory()) return differs(target, files.get(copy)!) ? [target] : [];
  return [...files].filter(([path, content]) => differs(join(target, path), content)).map(([path]) => path);
}
