import { afterEach, describe, expect, it, vi } from 'vitest';
import { failOpen } from '../scripts/fail-open.mjs';

const config = {
  name: 'cookiestack-edge',
  routes: [
    { pattern: 'a.test/x*', zone_name: 'a.test' },
    { pattern: '*.a.test/x*', zone_name: 'a.test' },
  ],
};
const deployed = [
  { id: 'r1', pattern: 'a.test/x*', script: 'cookiestack-edge', request_limit_fail_open: false },
  { id: 'r2', pattern: '*.a.test/x*', script: 'cookiestack-edge', request_limit_fail_open: false },
  { id: 'r3', pattern: 'lm.a.test/*', script: 'other', request_limit_fail_open: false },
];

interface Call {
  method: string;
  path: string;
  body?: unknown;
}

function cloudflare(routes: object[], { accept = true } = {}) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const path = url.replace('https://api.cloudflare.com/client/v4', '');
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ method: init.method ?? 'GET', path, body });
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer token');
    if (path.startsWith('/zones?name=')) return Response.json({ success: true, result: [{ id: 'z1' }] });
    if (init.method !== 'PUT') return Response.json({ success: true, result: routes });
    return Response.json({ success: true, result: { ...body, request_limit_fail_open: accept } });
  });
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('failOpen', () => {
  it('switches this Worker routes to fail open and leaves other routes alone', async () => {
    const calls = cloudflare(deployed);
    await failOpen(config, 'token');
    expect(calls.filter((call) => call.method === 'PUT')).toEqual(
      deployed.slice(0, 2).map(({ id, pattern, script }) => ({
        method: 'PUT',
        path: `/zones/z1/workers/routes/${id}`,
        body: { pattern, script, request_limit_fail_open: true },
      })),
    );
  });

  it('fails when a configured route is not deployed', async () => {
    cloudflare(deployed.slice(0, 1));
    await expect(failOpen(config, 'token')).rejects.toThrow('*.a.test/x*');
  });

  it('fails when Cloudflare does not confirm the mode', async () => {
    cloudflare(deployed, { accept: false });
    await expect(failOpen(config, 'token')).rejects.toThrow('a.test/x*');
  });

  it('fails on an API error', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ success: false, errors: [{ message: 'denied' }] }));
    await expect(failOpen(config, 'token')).rejects.toThrow('denied');
  });

  it('switches the other zones when one refuses, then names what is left', async () => {
    const calls = cloudflare(deployed);
    const answer = fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) =>
      url.endsWith('/zones?name=b.test') ? Response.json({ success: true, result: [] }) : answer(url, init));
    const routes = [{ pattern: 'b.test/x*', zone_name: 'b.test' }, ...config.routes];
    await expect(failOpen({ ...config, routes }, 'token')).rejects.toThrow(/b\.test: the token does not see this zone[^]*deploy can be run again/);
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(2);
  });

  it('fails without a token', async () => {
    await expect(failOpen(config, undefined)).rejects.toThrow('CLOUDFLARE_API_TOKEN');
  });
});
