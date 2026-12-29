import { GOOGLE_COOKIE, type Gateway } from './config';

const PRIVATE_HEADER = /^(authorization|proxy-authorization|cf-access-.*|x-forwarded-(countryregion|country|region|geolocation))$/;

function findGateway(gateways: readonly Gateway[], { hostname, pathname }: URL): Gateway | undefined {
  return gateways.find(
    ({ zone, path }) => (hostname === zone || hostname.endsWith(`.${zone}`)) && pathname.startsWith(path),
  );
}

// https://developers.google.com/tag-platform/tag-manager/gateway/setup-guide?setup=manual
function toGoogleRequest(request: Request, url: URL): Request {
  const forwarded = new Request(url, request);
  const { headers } = forwarded;

  for (const name of [...headers.keys()]) {
    if (PRIVATE_HEADER.test(name)) headers.delete(name);
  }

  const cookies = (headers.get('cookie') ?? '').split(/;\s*/).filter((cookie) => GOOGLE_COOKIE.test(cookie));
  if (cookies.length) headers.set('cookie', cookies.join('; '));
  else headers.delete('cookie');

  const { country, regionCode } = (request.cf ?? {}) as IncomingRequestCfProperties;
  if (country) headers.set('x-forwarded-country', country);
  if (regionCode) headers.set('x-forwarded-region', regionCode);

  const ip = headers.get('cf-connecting-ip');
  if (ip) headers.append('x-forwarded-for', ip);

  return forwarded;
}

export const createGateway = (gateways: readonly Gateway[]) => ({
  async fetch(request, _env, ctx): Promise<Response> {
    ctx.passThroughOnException();

    const url = new URL(request.url);
    const gateway = findGateway(gateways, url);
    if (!gateway) return fetch(request);

    url.protocol = 'https:';
    url.port = '';
    url.hostname = gateway.origin;
    const response = await fetch(toGoogleRequest(request, url), { redirect: 'manual', cache: 'no-store' });

    const marked = new Response(response.body, response);
    marked.headers.set('x-tsa-gtg', 'worker');
    return marked;
  },
} satisfies ExportedHandler);
