import { CONSENT_PATH, FORGET_PATH, LOG_PATH, workerFile, type Entry } from './compose';
import { createLog, type LogEnv } from './log';

export { CONSENT_PATH, type Entry };

interface Instance {
  entries: readonly Entry[];
  /** Module source by version. */
  files: Readonly<Record<string, string>>;
}

/** FNV-1a: tells two files apart, nothing more. */
function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(16);
}

const NOT_FOUND = () => new Response('Not found', { status: 404 });
const NOT_ALLOWED = (allow: string, headers?: Record<string, string>) => new Response('Method not allowed', { status: 405, headers: { allow, ...headers } });

/** What the measurement server sets, by the category whose refusal expires it: under the zone of the host, path `/`. */
const SERVER_COOKIES = [['analytics', ['FPID', 'FPLC']], ['marketing', ['_gtmeec']]] as const;

/** The refusal of a request that is not a POST of the site's own pages. */
function refused(request: Request, { origin }: URL): Response | undefined {
  const headers = { 'cache-control': 'no-store' };
  if (request.method !== 'POST') return NOT_ALLOWED('POST', headers);
  const from = request.headers.get('sec-fetch-site');
  if (from ? from !== 'same-origin' : request.headers.get('origin') !== origin) return new Response('Forbidden', { status: 403, headers });
}

/** Acts for the site's own pages only; reads nothing but the refused categories in the query. */
function forget(request: Request, url: URL, zone: string): Response {
  const no = refused(request, url);
  if (no) return no;
  const { searchParams } = url;
  const headers = new Headers({ 'cache-control': 'no-store' });
  for (const [category, names] of SERVER_COOKIES) {
    if (searchParams.has(category)) for (const name of names) headers.append('set-cookie', `${name}=; Max-Age=0; Domain=${zone}; Path=/; Secure; HttpOnly`);
  }
  return new Response(null, { status: 204, headers });
}

export function createHandler({ entries, files }: Instance): ExportedHandler<LogEnv> {
  const missing = entries.filter(({ version }) => typeof files[version] !== 'string');
  if (missing.length) throw new Error(`No file in versions/ for: ${missing.map(({ version }) => version).join(', ')}`);
  const served = new Map(entries.map((entry) => {
    const { host, zone, version, settings, log } = entry;
    const body = workerFile(files[version]!, entry);
    // With settings built in, the file changes without a new version: the tag follows the content.
    return [host, { zone, version, log, body, etag: settings ? `"${version}-${fingerprint(body)}"` : `"${version}"` }];
  }));
  const consentLog = createLog();
  const days = entries.find((entry) => entry.log)?.log!.days;
  /** Old decisions are deleted in the background while visitors come, and no answer waits for it: no scheduled task of the account is taken. */
  const expire = (env: LogEnv, ctx: ExecutionContext) => { if (days) ctx.waitUntil(consentLog.expire(env.CONSENT_LOG!, days)); };

  return {
    async fetch(request, env, ctx): Promise<Response> {
      // Bypassed or failing Worker: the origin serves its own copy of the file.
      ctx.passThroughOnException();

      const url = new URL(request.url);
      const file = served.get(url.hostname.toLowerCase());
      if (file && url.pathname === FORGET_PATH) return forget(request, url, file.zone);
      if (file?.log && url.pathname === LOG_PATH) {
        const no = refused(request, url);
        if (no) return no;
        expire(env, ctx);
        return consentLog.receive(request, env, url.hostname.toLowerCase(), file.log);
      }
      if (!file || url.pathname !== CONSENT_PATH) return NOT_FOUND();
      if (request.method !== 'GET' && request.method !== 'HEAD') return NOT_ALLOWED('GET, HEAD');

      expire(env, ctx);
      const { version, etag } = file;
      const headers = {
        'cache-control': 'public, max-age=300',
        etag,
        'x-cookiestack': version,
      };
      const cached = request.headers.get('if-none-match')?.split(/\s*,\s*/).includes(etag);
      if (cached) return new Response(null, { status: 304, headers });
      const body = request.method === 'HEAD' ? null : file.body;
      return new Response(body, { headers: { ...headers, 'content-type': 'text/javascript; charset=utf-8' } });
    },
  };
}
