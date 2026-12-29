import { describe, expect, it, vi } from 'vitest';
import { createHandler } from '../src/handler';

const ENTRIES = [
  { host: 'a.example.test', zone: 'example.test', version: '1.0.0' },
  { host: 'b.example.test', zone: 'example.test', version: '1.1.0' },
];
const FILES = { '1.0.0': 'console.log("one")', '1.1.0': 'console.log("two")' };

const handler = createHandler({ entries: ENTRIES, files: FILES });
const passThroughOnException = vi.fn();

function run(url: string, init: RequestInit = {}): Promise<Response> {
  const ctx = { passThroughOnException, waitUntil: vi.fn() };
  return handler.fetch(new Request(url, init) as never, {} as never, ctx as never) as Promise<Response>;
}

describe('consent file', () => {
  it('serves the version registered for the host', async () => {
    const a = await run('https://a.example.test/_c/consent.js');
    const b = await run('https://b.example.test/_c/consent.js');
    expect(await a.text()).toBe(FILES['1.0.0']);
    expect(await b.text()).toBe(FILES['1.1.0']);
    expect(a.headers.get('x-cookiestack')).toBe('1.0.0');
    expect(b.headers.get('x-cookiestack')).toBe('1.1.0');
  });

  it('sets type, short cache and a version ETag', async () => {
    const { status, headers } = await run('https://a.example.test/_c/consent.js');
    expect(status).toBe(200);
    expect(headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(headers.get('cache-control')).toBe('public, max-age=300');
    expect(headers.get('etag')).toBe('"1.0.0"');
  });

  it('answers HEAD without a body', async () => {
    const response = await run('https://a.example.test/_c/consent.js', { method: 'HEAD' });
    expect(response.status).toBe(200);
    expect(response.headers.get('x-cookiestack')).toBe('1.0.0');
    expect(await response.text()).toBe('');
  });

  it('answers 304 when the ETag matches', async () => {
    const response = await run('https://a.example.test/_c/consent.js', { headers: { 'if-none-match': '"1.0.0"' } });
    expect(response.status).toBe(304);
    expect(response.headers.get('etag')).toBe('"1.0.0"');
    expect(await response.text()).toBe('');
  });

  it('sends the new file when the ETag is of an older version', async () => {
    const response = await run('https://a.example.test/_c/consent.js', { headers: { 'if-none-match': '"0.9.0"' } });
    expect(response.status).toBe(200);
  });

  it('ignores the query string and the case of the host', async () => {
    const response = await run('https://A.Example.Test/_c/consent.js?v=1');
    expect(response.status).toBe(200);
  });
});

describe('everything else', () => {
  it.each([
    ['host outside the registry', 'https://other.example.test/_c/consent.js'],
    ['other file under the path', 'https://a.example.test/_c/other.js'],
    ['longer path', 'https://a.example.test/_c/consent.js/x'],
  ])('404 for %s', async (_name, url) => {
    const response = await run(url);
    expect(response.status).toBe(404);
    expect(response.headers.get('x-cookiestack')).toBeNull();
  });

  it('405 for methods other than GET and HEAD', async () => {
    const response = await run('https://a.example.test/_c/consent.js', { method: 'POST', body: 'x' });
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET, HEAD');
  });

  it('lets the origin answer when the Worker fails', async () => {
    passThroughOnException.mockClear();
    await run('https://a.example.test/_c/consent.js');
    expect(passThroughOnException).toHaveBeenCalledTimes(1);
  });

  it('fails the build of a handler when a registered version has no file', () => {
    expect(() => createHandler({ entries: ENTRIES, files: { '1.0.0': 'x' } })).toThrow('1.1.0');
  });
});

describe('forgetting the cookies of the measurement server', () => {
  const URL_A = 'https://a.example.test/_c/forget';
  const own = { 'sec-fetch-site': 'same-origin' };
  const post = (query: string, headers: Record<string, string> = own) => run(`${URL_A}${query}`, { method: 'POST', headers });
  const expired = (name: string) => `${name}=; Max-Age=0; Domain=example.test; Path=/; Secure; HttpOnly`;

  it.each([
    ['?analytics', ['FPID', 'FPLC']],
    ['?marketing', ['_gtmeec']],
    ['?analytics&marketing', ['FPID', 'FPLC', '_gtmeec']],
    ['?necessary&other', []],
    ['', []],
  ])('expires for %s the cookies %j under the zone of the host', async (query, names) => {
    const response = await post(query);
    expect(response.status).toBe(204);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.getSetCookie()).toEqual(names.map(expired));
  });

  it('accepts a matching Origin when the browser sends no Sec-Fetch-Site', async () => {
    expect((await post('?marketing', { origin: 'https://a.example.test' })).status).toBe(204);
  });

  it.each([
    ['another site', { 'sec-fetch-site': 'cross-site', origin: 'https://a.example.test' }],
    ['a sibling host', { 'sec-fetch-site': 'same-site' }],
    ['another Origin', { origin: 'https://b.example.test' }],
    ['neither header', {}],
  ] as [string, Record<string, string>][])('refuses a request from %s', async (_name, headers) => {
    const response = await post('?analytics', headers);
    expect(response.status).toBe(403);
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it('answers POST only, and only on hosts of the instance', async () => {
    const get = await run(URL_A, { headers: own });
    expect([get.status, get.headers.get('allow')]).toEqual([405, 'POST']);
    expect((await run('https://other.example.test/_c/forget', { method: 'POST', headers: own })).status).toBe(404);
  });
});
