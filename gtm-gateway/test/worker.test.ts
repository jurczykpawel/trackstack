import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadInstance } from '../../cookiestack-edge/scripts/instance';
import { createGateway } from '../src/index';

// The example's gateway and two more invented zones, so that one zone's path is checked against another's.
const worker = createGateway([
  ...loadInstance(new URL('../../test/fixtures/client', import.meta.url).pathname).gateways,
  { zone: 'example.net', path: '/q7w8/', origin: 'gtm-ddd444.fps.goog' },
  { zone: 'example.com', path: '/m3n4/', origin: 'gtm-eee555.fps.goog' },
]);

const ORIGIN_BODY = 'container';

let upstream: ReturnType<typeof vi.fn>;
const passThroughOnException = vi.fn();

beforeEach(() => {
  upstream = vi.fn(async () => new Response(ORIGIN_BODY, { headers: { 'content-type': 'application/javascript' } }));
  vi.stubGlobal('fetch', upstream);
});

afterEach(() => {
  vi.unstubAllGlobals();
  passThroughOnException.mockClear();
});

interface Visitor {
  country?: string;
  regionCode?: string;
}

function incoming(url: string, init: RequestInit = {}, cf?: Visitor): Request {
  const request = new Request(url, init);
  if (cf) Object.defineProperty(request, 'cf', { value: cf });
  return request;
}

function run(request: Request): Promise<Response> {
  const ctx = { passThroughOnException, waitUntil: vi.fn() };
  return worker.fetch(request as never, {} as never, ctx as never) as Promise<Response>;
}

async function forward(url: string, init: RequestInit = {}, cf?: Visitor) {
  const response = await run(incoming(url, init, cf));
  expect(upstream).toHaveBeenCalledTimes(1);
  const [sent, options] = upstream.mock.calls[0] as [Request, RequestInit | undefined];
  return { response, sent, options };
}

describe('path and host mapping', () => {
  it.each([
    ['https://example.org/x1y2/', 'https://gtm-aaa111.fps.goog/x1y2/'],
    ['https://app.example.org/x1y2/healthy', 'https://gtm-aaa111.fps.goog/x1y2/healthy'],
    ['https://a.b.example.org/x1y2/g/collect', 'https://gtm-aaa111.fps.goog/x1y2/g/collect'],
    ['https://example.net/q7w8/', 'https://gtm-ddd444.fps.goog/q7w8/'],
    ['https://courses.example.net/q7w8/healthy', 'https://gtm-ddd444.fps.goog/q7w8/healthy'],
    ['https://example.com/m3n4/', 'https://gtm-eee555.fps.goog/m3n4/'],
    ['https://www.example.com/m3n4/healthy', 'https://gtm-eee555.fps.goog/m3n4/healthy'],
  ])('sends %s to %s', async (from, to) => {
    const { sent } = await forward(from);
    expect(sent.url).toBe(to);
  });

  it('keeps the query string byte for byte', async () => {
    const query = '?id=GTM-FFF666&l=dataLayer&x=a%20b&x=c+d&empty=';
    const { sent } = await forward(`https://app.example.org/x1y2/${query}`);
    expect(sent.url).toBe(`https://gtm-aaa111.fps.goog/x1y2/${query}`);
  });

  it('always calls Google over https on the default port', async () => {
    const { sent } = await forward('http://example.org:8080/x1y2/');
    expect(sent.url).toBe('https://gtm-aaa111.fps.goog/x1y2/');
  });
});

describe('requests outside the gateway paths', () => {
  it.each([
    'https://example.org/',
    'https://example.org/x1y2',
    'https://example.org/x1y2-offer',
    'https://example.org/blog/x1y2/',
    'https://example.org/X1Y2/',
    'https://example.org/q7w8/',
    'https://example.net/x1y2/',
    'https://example.com/x1y2/',
    'https://example.org/m3n4/',
    'https://evilexample.org/x1y2/',
    'https://example.org.evil.test/x1y2/',
  ])('passes %s to the origin untouched', async (url) => {
    const request = incoming(url, { headers: { cookie: 'session=abc', authorization: 'Basic x' } });
    const response = await run(request);
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(upstream.mock.calls[0]).toEqual([request]);
    expect(response.headers.has('x-tsa-gtg')).toBe(false);
    expect(await response.text()).toBe(ORIGIN_BODY);
  });

  it('falls back to the origin if the Worker throws', async () => {
    await run(incoming('https://example.org/'));
    expect(passThroughOnException).toHaveBeenCalled();
  });
});

describe('forwarded request', () => {
  it('keeps the method and body', async () => {
    const { sent } = await forward('https://example.org/x1y2/g/collect?v=2', {
      method: 'POST',
      body: 'en=page_view',
    });
    expect(sent.method).toBe('POST');
    expect(await sent.text()).toBe('en=page_view');
  });

  it('keeps browser headers Google needs', async () => {
    const { sent } = await forward('https://example.org/x1y2/', {
      headers: { 'user-agent': 'UA', referer: 'https://example.org/', 'accept-language': 'en' },
    });
    expect(sent.headers.get('user-agent')).toBe('UA');
    expect(sent.headers.get('referer')).toBe('https://example.org/');
    expect(sent.headers.get('accept-language')).toBe('en');
  });

  it('adds visitor country and region', async () => {
    const { sent } = await forward('https://example.org/x1y2/', {}, { country: 'PL', regionCode: '14' });
    expect(sent.headers.get('x-forwarded-country')).toBe('PL');
    expect(sent.headers.get('x-forwarded-region')).toBe('14');
  });

  it('drops geolocation headers sent by the client', async () => {
    const { sent } = await forward(
      'https://example.org/x1y2/',
      {
        headers: {
          'x-forwarded-countryregion': 'US-CA',
          'x-forwarded-country': 'US',
          'x-forwarded-region': 'CA',
          'x-forwarded-geolocation': 'latlong=1,2;city=x',
        },
      },
      { country: 'PL' },
    );
    expect(sent.headers.get('x-forwarded-country')).toBe('PL');
    expect(sent.headers.has('x-forwarded-countryregion')).toBe(false);
    expect(sent.headers.has('x-forwarded-region')).toBe(false);
    expect(sent.headers.has('x-forwarded-geolocation')).toBe(false);
  });

  it('appends the connecting IP to X-Forwarded-For', async () => {
    const { sent } = await forward('https://example.org/x1y2/', {
      headers: { 'cf-connecting-ip': '203.0.113.7' },
    });
    expect(sent.headers.get('x-forwarded-for')).toBe('203.0.113.7');
  });

  it('leaves X-Forwarded-For unset when the IP is unknown', async () => {
    const { sent } = await forward('https://example.org/x1y2/');
    expect(sent.headers.has('x-forwarded-for')).toBe(false);
  });

  it('forwards only Google measurement cookies', async () => {
    const google = [
      '_ga=GA1.1.1.2',
      '_ga_EXAMPLE001=GS2.1',
      '_gid=GA1.2',
      '_gcl_au=1.1',
      '_gac_UA-1=1.2',
      'FPID=FPID2.2.abc',
      'FPLC=xyz',
      'FPAU=1.1',
      'FPGCLAW=2.1',
    ];
    const other = [
      'wordpress_logged_in_abc=admin',
      'sb-ref-auth-token=jwt',
      'PHPSESSID=1',
      'CF_Authorization=jwt',
      '_fbp=fb.1',
      'cc_cookie=%7B%7D',
      'fp_session=1',
      '_gateway_session=1',
      '_gcl_=1',
      '_ga_session=1',
      'FPS_LOGIN=1',
    ];
    const { sent } = await forward('https://example.net/q7w8/', {
      headers: { cookie: [...other, ...google].join('; ') },
    });
    expect(sent.headers.get('cookie')).toBe(google.join('; '));
  });

  it('sends no Cookie header when nothing is left', async () => {
    const { sent } = await forward('https://example.net/q7w8/', {
      headers: { cookie: 'wordpress_logged_in_abc=admin' },
    });
    expect(sent.headers.has('cookie')).toBe(false);
  });

  it('removes credentials and Cloudflare Access identity', async () => {
    const { sent } = await forward('https://stats.example.org/x1y2/', {
      headers: {
        authorization: 'Basic x',
        'proxy-authorization': 'Basic y',
        'cf-access-jwt-assertion': 'jwt',
        'cf-access-authenticated-user-email': 'someone@example.com',
        'cf-access-client-secret': 's',
      },
    });
    expect([...sent.headers.keys()].filter((name) => /authorization|cf-access/.test(name))).toEqual([]);
  });

  it('does not follow redirects and does not use the cache', async () => {
    const { options } = await forward('https://example.org/x1y2/');
    expect(options).toEqual({ redirect: 'manual', cache: 'no-store' });
  });
});

describe('response', () => {
  it('is marked as served by the Worker and otherwise unchanged', async () => {
    const headers = new Headers({ 'content-type': 'application/javascript', 'cache-control': 'private, max-age=900' });
    headers.append('set-cookie', 'FPID=1; Path=/');
    headers.append('set-cookie', 'FPLC=2; Path=/');
    upstream.mockResolvedValueOnce(new Response(ORIGIN_BODY, { headers }));
    const { response } = await forward('https://example.org/x1y2/');
    expect(response.headers.get('x-tsa-gtg')).toBe('worker');
    expect(response.headers.get('cache-control')).toBe('private, max-age=900');
    expect(response.headers.getSetCookie()).toEqual(['FPID=1; Path=/', 'FPLC=2; Path=/']);
    expect(await response.text()).toBe(ORIGIN_BODY);
  });

  it('hands a redirect from Google back to the browser', async () => {
    const location = 'https://www.googletagmanager.com/gtm.js?id=GTM-FFF666&fps=fc';
    upstream.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location } }));
    const { response } = await forward('https://example.org/x1y2/?id=GTM-FFF666');
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(location);
    expect(response.headers.get('x-tsa-gtg')).toBe('worker');
  });
});
