import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadInstance } from '../../cookiestack-edge/scripts/instance';
import { build } from '../scripts/build';

const example = () => loadInstance(new URL('../../test/fixtures/client', import.meta.url).pathname);
const routes = (zone: string, path: string) => [zone, `*.${zone}`].map((host) => ({ pattern: `${host}${path}*`, zone_name: zone }));

describe('build', () => {
  it('takes the origin from the zone apex when another host of the zone names the path', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gateway-instance-'));
    cpSync(new URL('../../test/fixtures/client', import.meta.url).pathname, dir, { recursive: true });
    const file = join(dir, 'brands', 'example.json');
    const brand = JSON.parse(readFileSync(file, 'utf8'));
    const [site, shop] = brand.groups[0].sites;
    Object.assign(shop, { gtmId: 'GTM-DDD444', gtmPath: site.gtmPath });
    delete site.gtmPath;
    writeFileSync(file, JSON.stringify(brand));
    expect(loadInstance(dir).gateways).toEqual([{ zone: 'example.org', path: '/x1y2/', origin: 'gtm-aaa111.fps.goog' }]);
  });

  it('writes the Worker of a client, with no other address and no logs', () => {
    const out = mkdtempSync(join(tmpdir(), 'gateway-'));
    const wrangler = build(example(), out);
    expect(JSON.parse(readFileSync(join(out, 'wrangler.jsonc'), 'utf8'))).toEqual(wrangler);
    expect(wrangler.routes).toEqual(routes('example.org', '/x1y2'));
    expect([wrangler.workers_dev, wrangler.preview_urls, wrangler.logpush, wrangler.observability]).toEqual([false, false, false, { enabled: false }]);
    expect(readFileSync(join(out, 'worker.ts'), 'utf8')).toContain('"origin":"gtm-aaa111.fps.goog"');
  });
});

describe('hosting', () => {
  const changed = (edit: (instance: any) => void) => {
    const dir = mkdtempSync(join(tmpdir(), 'gateway-hosting-'));
    cpSync(new URL('../../test/fixtures/client', import.meta.url).pathname, dir, { recursive: true });
    const file = join(dir, 'instance.json');
    const instance = JSON.parse(readFileSync(file, 'utf8'));
    edit(instance);
    writeFileSync(file, JSON.stringify(instance));
    return dir;
  };

  it('gives the gateway the same account from both notations', () => {
    const old = changed((instance) => { delete instance.hosting; Object.assign(instance, { worker: 'example-consent', account_id: '0'.repeat(32) }); });
    const account = (dir: string) => build(loadInstance(dir), mkdtempSync(join(tmpdir(), 'gateway-'))).account_id;
    expect(account(old)).toBe('0'.repeat(32));
    expect(account(example().dir)).toBe('0'.repeat(32));
  });

  it('has no gateway commands for files', () => {
    const dir = changed((instance) => { instance.hosting = { type: 'files' }; });
    const brand = join(dir, 'brands', 'example.json');
    writeFileSync(brand, readFileSync(brand, 'utf8').replace(/"gtmPath": "[^"]*",?/g, ''));
    for (const command of ['build', 'dev', 'deploy']) {
      const { status, stderr } = spawnSync('npx', ['tsx', 'scripts/cli.ts', command, '--instance', dir], { cwd: new URL('../', import.meta.url).pathname, encoding: 'utf8' });
      expect([status, stderr]).toEqual([1, expect.stringMatching(/hosting\.type "files"/)]);
    }
  }, 30_000);
});
