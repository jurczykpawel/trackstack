import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveSite } from '../../packages/site-consent/src/config';
import { createHandler } from '../src/handler';
import { build, loadInstance, servedFiles } from '../scripts/instance';
import { FILES } from '../src/versions';

const root = new URL('../../', import.meta.url).pathname;
const client = loadInstance(join(root, 'test/fixtures/client'));
const entry = (host: string) => client.entries.find((found) => found.host === host)!;

describe('hosts without settings', () => {
  it('serves the module byte for byte, with the version as ETag', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bare-'));
    cpSync(join(root, 'test/fixtures/client'), dir, { recursive: true, filter: (path) => !path.endsWith('/dist') });
    const file = join(dir, 'instance.json');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), moduleOnlyHosts: ['docs.example.org'] }));
    const bare = loadInstance(dir);
    expect(bare.entries.filter((found) => !found.settings).map((found) => found.host)).toEqual(['docs.example.org']);
    const handler = createHandler({ entries: bare.entries, files: FILES });
    const response = (await handler.fetch!(new Request('https://docs.example.org/_c/consent.js') as never, {} as never, { passThroughOnException() {} } as never)) as Response;
    expect(await response.text()).toBe(FILES[bare.instance.moduleVersion]);
    expect(response.headers.get('etag')).toBe(`"${bare.instance.moduleVersion}"`);
  });
});

it('serves the example client the same bytes as before the consent log', async () => {
  const handler = createHandler({ entries: client.entries, files: FILES });
  const hashes: Record<string, string> = {};
  for (const { host } of client.entries) {
    const response = (await handler.fetch!(new Request(`https://${host}/_c/consent.js`) as never, {} as never, { passThroughOnException() {} } as never)) as Response;
    hashes[host] = createHash('sha256').update(await response.text()).digest('hex').slice(0, 16);
  }
  expect(hashes).toEqual({ 'example.org': '02088b4bb4dd8581', 'www.example.org': '02088b4bb4dd8581', 'shop.example.org': '2c5dd06e132f566c', 'app.example.org': 'b2413c18fde18b5c' });
});

describe('build', () => {
  it('leaves the routes out of a content-only publication', () => {
    const out = mkdtempSync(join(tmpdir(), 'content-only-'));
    const written = () => JSON.parse(readFileSync(join(out, 'wrangler.jsonc'), 'utf8'));
    build(client, out, { contentOnly: true });
    expect(written()).not.toHaveProperty('routes');
    expect(written()).toMatchObject({ workers_dev: false, preview_urls: false });
    build(client, out);
    expect(written().routes).toHaveLength(client.entries.length);
  });

  it('writes ready files, routes and the Worker of an instance', () => {
    const instance = client;
    const out = mkdtempSync(join(tmpdir(), 'instance-'));
    const wrangler = build(instance, out)!;
    expect(wrangler).toMatchObject({ name: 'example-consent', account_id: '0'.repeat(32) });
    expect(wrangler.routes.map((route) => route.pattern)).toEqual(instance.entries.map(({ host }) => `${host}/_c/*`));
    for (const { host, zone_name } of wrangler.routes.map((route) => ({ host: route.pattern.split('/')[0]!, zone_name: route.zone_name }))) {
      expect(host === zone_name || host.endsWith(`.${zone_name}`), host).toBe(true);
    }
    expect([wrangler.workers_dev, wrangler.preview_urls, wrangler.logpush, wrangler.observability]).toEqual([false, false, false, { enabled: false }]);
    expect(JSON.parse(readFileSync(join(out, 'wrangler.jsonc'), 'utf8'))).toEqual(wrangler);
    for (const [host, file] of servedFiles(instance)) expect(readFileSync(join(out, 'hosts', host, '_c/consent.js'), 'utf8')).toBe(file);
    expect(readdirSync(join(out, 'hosts'))).toHaveLength(instance.entries.length);
    expect(readFileSync(join(out, 'worker.ts'), 'utf8')).toContain('createHandler');
  });

  it('gives the example client one decision for site and shop and another for the app', () => {
    const cookie = (host: string) => resolveSite(entry(host).settings!).cookie.name;
    expect(entry('shop.example.org').hosts).toEqual(['example.org', 'www.example.org', 'shop.example.org']);
    expect(cookie('shop.example.org')).toBe(cookie('example.org'));
    expect(cookie('app.example.org')).not.toBe(cookie('example.org'));
  });
});

it('never logs requests', () => {
  for (const name of ['handler.ts', 'compose.ts']) expect(readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8')).not.toMatch(/console\./);
});
