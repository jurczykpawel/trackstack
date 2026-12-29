import { themeCss, type Theme } from './theme.js';

/** Path of the consent file on every host. A copy at the same path on the site's own server is the fallback when the Worker is bypassed. */
export const CONSENT_PATH = '/_c/consent.js';
/** Expires cookies no script can reach. Only the Worker answers it, so only the file it serves names it. */
export const FORGET_PATH = '/_c/forget';
/** Takes the decisions of an instance with a consent log. Like FORGET_PATH, only the file the Worker serves names it. */
export const LOG_PATH = '/_c/log';
export const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export interface ConsentLog {
  /** How long a decision is kept. */
  days: number;
  /** Language to the hash of the text this publication shows. */
  variants: Record<string, string>;
  /** Hash of every text the host was ever shown, to the `brand/group` it was shown under: a decision may have waited in a browser. */
  accepted: Record<string, string>;
}

export interface Entry {
  host: string;
  /** Cloudflare zone of the host; its route is created in it. */
  zone: string;
  /** Version of the module this host gets: a file in versions/. */
  version: string;
  /** Consent settings built into the file; without them the page brings its own data block. */
  settings?: object;
  /** Hosts of the consent group: the only ones the file with settings acts on. */
  hosts?: readonly string[];
  /** The host kept a consent cookie for itself before the group got `cookie.domain`. */
  ownCookieBefore?: boolean;
  /** Set for a host that shows a banner, in an instance with a consent log. */
  log?: ConsentLog;
}

/**
 * The module reads the oldest cookie of its name, so a cookie the host set for itself would hide every later decision under the
 * shared domain. Expiring it shows which values were its own. Next to a shared cookie only what both accept stays: a refusal in
 * either one holds. Alone, a refusal of everything moves to the shared domain; an acceptance stays with the host.
 */
const FOLD_OWN_COOKIE = `try{const{name,domain}=settings.cookie,host=location.hostname;
const read=()=>document.cookie.split('; ').filter(c=>c.startsWith(name+'=')).map(c=>c.slice(name.length+1));
const parse=value=>JSON.parse(decodeURIComponent(value));
const write=(value,to,expires)=>{document.cookie=name+'='+value+'; Domain='+to+'; Path=/; SameSite=Lax; Expires='+new Date(expires).toUTCString()+(location.protocol==='https:'?'; Secure':'')};
const all=read();
if(host!==domain&&all.length){
write('',host,0);
const shared=read(),own=all.filter(value=>!shared.includes(value));
if(own.length){
const old=parse(own[0]),kept=shared.length?parse(shared[0]):old;
const categories=kept.categories.filter(category=>old.categories.includes(category));
if(!shared.length)write(own[0],categories.some(category=>category!=='necessary')?host:domain,old.expirationTime);
else if(categories.length<kept.categories.length)write(encodeURIComponent(JSON.stringify({...kept,categories})),domain,kept.expirationTime);
}}}catch{}
`;

/**
 * Puts the theme into the block the module reads its banner CSS from, ahead of the page's own rules. It waits for the parsed page,
 * which may bring that block further down, and stays in the document: the module reads it only after load.
 */
const themeBlock = (css: string) => `{const add=()=>{let own='',block=document.getElementById('visitor-prefs-styles');
if(block)try{own=JSON.parse(block.textContent)||''}catch{}
else{block=document.createElement('script');block.type='application/json';block.id='visitor-prefs-styles';document.head.append(block)}
block.textContent=JSON.stringify(${JSON.stringify(css)}+own)};
document.readyState==='loading'?addEventListener('DOMContentLoaded',add,{once:true}):add();
document.addEventListener('astro:after-swap',add)}
`;

/**
 * The module reads its settings from the data block `visitor-prefs-config` while it starts. This puts ours first in <head> for that
 * moment and removes it again. The page can set `lang` and, without a log, `policyHref`. The file acts on `hosts` only; elsewhere
 * `?consent-preview` shows the banner with a stand-in container, no analytics, no log and a cookie of its own.
 * With `ownCookieBefore` the host's old cookie is folded into the shared one first. `forgetPath` is for the Worker: a copy on the
 * site's own server has nothing to answer it; the same holds for `log`.
 */
export function withSettings(code: string, settings?: object, hosts: readonly string[] = [], ownCookieBefore = false, forgetPath?: string, log?: { logPath: string; logVariants: Record<string, string> }): string {
  if (!settings) return code;
  const { theme, ...own } = settings as { theme?: Theme };
  const css = theme ? themeCss(theme) : '';
  return `"use strict";(()=>{let settings=${JSON.stringify({ ...own, forgetPath, ...log })};
if(!${JSON.stringify(hosts)}.includes(location.hostname)){
if(!new URLSearchParams(location.search).has('consent-preview'))return;
settings={...settings,gtmId:settings.gtmId&&'GTM-PREVIEW',gtmPath:undefined,umami:undefined,${log ? 'logPath:undefined,' : ''}cookie:{name:(settings.cookie?.name??'cc_cookie')+'_preview'}};
}
${css && themeBlock(css)}${ownCookieBefore ? FOLD_OWN_COOKIE : ''}try{const page=JSON.parse(document.getElementById('visitor-prefs-config').textContent);for(const key of ${log ? "['lang']" : "['lang','policyHref']"})if(typeof page[key]==='string'&&page[key])settings[key]=page[key]}catch{}
const block=document.createElement('script');block.type='application/json';block.id='visitor-prefs-config';block.textContent=JSON.stringify(settings);document.head.prepend(block);
${code}
block.remove()})();
`;
}

/** The file the Worker serves to a host: the one place for it, so that a comparison with the live file cannot differ from it. */
export const workerFile = (code: string, { settings, hosts, ownCookieBefore, log }: Pick<Entry, 'settings' | 'hosts' | 'ownCookieBefore' | 'log'>) =>
  withSettings(code, settings, hosts, ownCookieBefore, FORGET_PATH, log && { logPath: LOG_PATH, logVariants: log.variants });
