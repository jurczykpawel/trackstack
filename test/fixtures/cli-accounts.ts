// Stand-in for Cloudflare, Google and the hosts of a client, loaded into the real command with --import. Its state lives in STUB_STATE.
import { readFileSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { join } from 'node:path';
import { fakeGtm } from './fake-gtm.ts';
import { JWKS_URL } from '../../licensing/seller.ts';
import { liveFile } from '../../operations.ts';

const STATE = process.env.STUB_STATE!;
/** The license server, with the key that signed the token of the test. */
const licenseServer = async (url: string) => Response.json(url.includes('jwks') ? { keys: [JSON.parse(process.env.STUB_LICENSE_KEY!)] } : { order_hashes: [] });
// No test waits for the pace of the Google API or for a host to catch up.
globalThis.setTimeout = ((run: (...a: unknown[]) => void, _ms?: number, ...args: unknown[]) => setImmediate(run, ...args)) as unknown as typeof setTimeout;

const revive = (_: string, value: any) => (value?.$map ? new Map(value.$map) : value);
const read = () => JSON.parse(readFileSync(STATE, 'utf8'), revive);
const write = (state: unknown) => writeFileSync(STATE, JSON.stringify(state, (_, value) => (value instanceof Map ? { $map: [...value] } : value)));

const ok = (result: unknown) => Response.json({ success: true, result });
const refused = (status: number) => Response.json({ success: false, errors: [{ message: 'no' }], result: null }, { status });

function cloudflare(state: any, method: string, url: URL, body: any): Response {
  const path = url.pathname.replace('/client/v4/', '');
  if (method !== 'GET') state.writes.push(`${method} ${path}`);
  let found: RegExpMatchArray | null;
  if ((found = path.match(/^accounts\/\w+\/workers\/scripts\/[\w-]+(\/settings)?$/))) {
    if (method === 'GET') return state.entries ? ok({}) : refused(404);
    state.entries = JSON.parse(readFileSync(join(process.env.STUB_INSTANCE!, 'dist', 'worker.ts'), 'utf8').match(/createHandler\(\{ entries: (.*), files: FILES \}\)/)![1]!);
    return ok({});
  }
  if (/^accounts\/\w+\/d1\/database$/.test(path)) {
    if (method === 'GET') return ok(state.databases.filter((db: any) => db.name.includes(url.searchParams.get('name'))));
    const db = { ...body, uuid: `11111111-2222-4333-8444-${String(state.databases.length + 1).padStart(12, '0')}` };
    state.databases.push(db);
    if (state.dieAfterDatabase) { delete state.dieAfterDatabase; write(state); process.exit(1); }
    return ok(db);
  }
  if (state.zonesHidden) return refused(403);
  if (path === 'zones') return ok([{ id: url.searchParams.get('name') }]);
  if ((found = path.match(/^zones\/([^/]+)\/workers\/routes(?:\/(\d+))?$/))) {
    const routes = state.routes;
    if (method === 'GET') return ok(routes);
    if (method === 'POST') { const route = { id: String(routes.length), ...body, request_limit_fail_open: false }; routes.push(route); return ok(route); }
    return ok(Object.assign(routes[Number(found[2])], body));
  }
  return refused(404);
}

const die = (state: any, after: string) => { if (state.dieAfter === after) { delete state.dieAfter; write(state); process.exit(1); } };

/** The accounts of Tag Manager and what creating a container and reading its snippet need; the rest is `fakeGtm`. */
function google(state: any, method: string, path: string, body: any): unknown {
  const accounts: string[] = state.gtmAccounts ?? ['1'];
  if (path === 'accounts') return { account: accounts.map((id) => ({ accountId: id, name: `Example ${id}`, path: `accounts/${id}` })) };
  let found = path.match(/^accounts\/(\d+)\/containers$/);
  if (found) {
    state.made ??= [];
    if (method === 'POST') {
      state.writes.push(`POST ${path}`);
      const publicId = `GTM-MADE${state.made.length + 1}`;
      const container = { publicId, path: `c/${publicId}`, name: body.name, account: found[1], usageContext: body.usageContext };
      state.made.push(container);
      state.containers[publicId] = { live: {}, latest: {}, workspaces: new Map(), versions: [] };
      die(state, 'container');
      return container;
    }
    const fixtures = found[1] === accounts[0] ? Object.keys(state.containers).filter((id) => !state.made.some((one: any) => one.publicId === id)).map((publicId) => ({ publicId, path: `c/${publicId}`, name: publicId })) : [];
    return { container: [...fixtures, ...state.made.filter((one: any) => one.account === found![1])].filter((one) => !state.invisible?.includes(one.publicId)) };
  }
  if ((found = path.match(/^c\/([\w-]+):snippet$/))) return { containerConfig: `config-of-${found[1]}` };
}

/** Admin API of Analytics, one list item per page so that paging is used. */
function analytics(state: any, method: string, url: URL, body: any): Response {
  const path = url.pathname.replace('/v1beta/', '');
  const page = (key: string, all: unknown[]) => {
    const at = Number(url.searchParams.get('pageToken') ?? 0);
    return Response.json({ [key]: all.slice(at, at + 1), ...(at + 1 < all.length && { nextPageToken: String(at + 1) }) });
  };
  state.properties ??= [];
  if (method !== 'GET') state.writes.push(`${method} ${path}`);
  if (path === 'accounts') return page('accounts', (state.gaAccounts ?? ['7']).map((id: string) => ({ name: `accounts/${id}`, displayName: `Stats ${id}` })));
  if (path === 'properties') {
    if (method === 'GET') return page('properties', state.properties.filter((one: any) => `parent:${one.parent}` === url.searchParams.get('filter')));
    const property = { ...body, name: `properties/${state.properties.length + 1}`, streams: [] };
    state.properties.push(property);
    die(state, 'property');
    return Response.json(property);
  }
  const property = state.properties.find((one: any) => path === `${one.name}/dataStreams`);
  if (!property) return new Response('{}', { status: 404 });
  if (method === 'GET') return page('dataStreams', property.streams);
  const stream = { ...body, webStreamData: { ...body.webStreamData, measurementId: `G-MADE${property.name.split('/')[1]}` } };
  property.streams.push(stream);
  return Response.json(stream);
}

/**
 * Graph API of Meta, one item per page. `state.meta` changes what the key is: `ads: false` as made in Events Manager,
 * `expired`, `accounts`, `pixels`, `unassigned` (ids it may not read), `createError`, `lost` ('500', 'cut' or 'empty': made, the number does not arrive).
 */
function meta(state: any, method: string, url: URL, body: any): Response {
  const meta = (state.meta ??= {}), path = url.pathname.replace(/^\/v[\d.]+\//, '');
  const no = (status: number, code: number, error_subcode?: number) => Response.json({ error: { message: 'no', code, error_subcode } }, { status });
  const page = (all: unknown[]) => {
    const at = Number(url.searchParams.get('after') ?? 0), next = new URL(url);
    next.searchParams.set('after', String(at + 1));
    // The real `next` repeats the key in the address, so it must not be followed.
    next.searchParams.set('access_token', 'from-meta');
    return Response.json({ data: all.slice(at, at + 1), paging: { cursors: { after: String(at + 1) }, ...(at + 1 < all.length && { next: next.href }) } });
  };
  const accounts: string[] = meta.accounts ?? ['500'];
  meta.pixels ??= [{ id: '100000000000001', name: 'Example shop', account: '500' }, { id: '100000000000002', name: 'Old pixel', account: '500' }];
  if (url.searchParams.has('access_token')) state.writes.push('a key in an address');
  if (method !== 'GET') state.writes.push(`${method} ${path}`);
  if (meta.expired) return no(400, 190);
  if (path === 'me') return Response.json({ id: '42', name: 'trackstack-robot' });
  if (path === 'me/permissions') return Response.json({ data: [meta.ads === false ? 'read_ads_dataset_quality' : 'ads_management'].map((permission) => ({ permission, status: 'granted' })) });
  if (path === 'me/adaccounts') return meta.ads === false ? no(400, 200) : page(accounts.map((id) => ({ id: `act_${id}`, name: `Ads ${id}` })));
  const found = path.match(/^act_(\d+)\/adspixels$/);
  if (found && method === 'GET') return page(meta.pixels.filter((one: any) => one.account === found[1]).map(({ id, name }: any) => ({ id, name })));
  if (found) {
    if (meta.createError) return no(400, meta.createError);
    const pixel = { id: String(2000000000000000 + meta.pixels.length), name: body.name, account: found[1] };
    meta.pixels.push(pixel);
    const lost = meta.lost;
    delete meta.lost;
    if (lost === 'cut') { write(state); throw new TypeError('fetch failed'); }
    if (lost === 'empty') return Response.json({ success: true });
    return lost ? no(500, 1) : Response.json({ id: pixel.id });
  }
  const pixel = meta.pixels.find((one: any) => one.id === path);
  if (!pixel) return no(400, 100, 33);
  return meta.ads === false || meta.unassigned?.includes(path) ? no(400, 100) : Response.json({ id: pixel.id, name: pixel.name });
}

globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
  const url = new URL(input), method = init.method ?? 'GET', state = read();
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
  let answer: Response;
  if (url.host === new URL(JWKS_URL).host) return licenseServer(url.href);
  if (url.host === 'graph.facebook.com') {
    if (new Headers(init.headers).get('authorization') !== `Bearer ${process.env.TRACKSTACK_SECRET_META_CAPI_TOKEN___EXAMPLE}`) return Response.json({ error: { code: 190 } }, { status: 400 });
    answer = meta(state, method, url, body);
  } else if (url.host === 'api.cloudflare.com') {
    if (new Headers(init.headers).get('authorization') !== 'Bearer cf-token') return refused(403);
    answer = cloudflare(state, method, url, body);
  } else if (url.host === 'oauth2.test') {
    const claims = JSON.parse(Buffer.from(new URLSearchParams(String(init.body)).get('assertion')!.split('.')[1]!, 'base64url').toString());
    state.scopes = [...new Set([...(state.scopes ?? []), ...claims.scope.split(' ')])];
    answer = Response.json({ access_token: 'google', expires_in: 3600 });
  } else if (url.host === 'analyticsadmin.googleapis.com') answer = analytics(state, method, url, body);
  else if (url.host === 'tagmanager.googleapis.com') {
    const account = google(state, method, url.pathname.replace('/tagmanager/v2/', ''), body);
    if (account) { write(state); return Response.json(account); }
    const gtm = fakeGtm(state.containers, async (what, _, run) => {
      if (!what.startsWith('GET ')) state.writes.push(what);
      if (state.gtmBroken && what.includes(':create_version')) throw Object.assign(new Error('broken'), { status: 500 });
      return run();
    });
    try {
      const answered = await gtm(method, url.pathname.replace('/tagmanager/v2/', '') + url.search, body) as any;
      answer = Response.json(answered);
    } catch (error) {
      answer = new Response('{}', { status: (error as { status?: number }).status ?? 500 });
    }
  } else if (url.pathname.endsWith('/healthy')) {
    // A measurement server answers `ok`; a test may give another body, or `null` for no connection.
    const body = state.health && url.origin in state.health ? state.health[url.origin] : 'ok';
    if (body === null) throw new TypeError('fetch failed');
    answer = new Response(body);
  } else if (state.behind) {
    // The hosts stand behind a proxy to the client's own server.
    answer = await new Promise<Response>((done, failed) => get({ port: state.behind, path: url.pathname, headers: { host: url.host } }, async (response) => {
      done(new Response(Buffer.concat(await response.toArray()), { status: response.statusCode, headers: response.headers as Record<string, string> }));
    }).on('error', failed));
  } else {
    const entry = state.entries?.find((e: any) => e.host === url.host);
    const routed = state.routes.some((r: any) => r.pattern === `${url.host}/_c/*` && r.script === 'example-consent');
    if (state.hosted?.[url.host]) answer = new Response(readFileSync(state.hosted[url.host], 'utf8'));
    // A place that still holds the previous file answers after the first new one.
    else if (entry && state.olderAfterNew?.includes(url.host)) answer = new Response('older', { headers: { 'x-cookiestack': entry.version } });
    else answer = entry && routed ? new Response(liveFile(entry), { headers: { 'x-cookiestack': entry.version } }) : new Response('', { status: 404 });
  }
  if (state.turnsOlder === url.host && answer.ok && state.writes.some((one: string) => one.includes('workers/scripts'))) state.olderAfterNew = [url.host];
  write(state);
  return answer;
}) as typeof fetch;


