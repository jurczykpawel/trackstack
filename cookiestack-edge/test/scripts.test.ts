import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addVersion } from '../scripts/add-version.mjs';
import { CONSENT_TEXT_REVISION } from '../../packages/site-consent/src/text';
import { reportStatus } from '../scripts/status.mjs';

async function instance() {
  const root = await mkdtemp(join(tmpdir(), 'cookiestack-edge-'));
  await mkdir(join(root, 'versions'));
  await mkdir(join(root, 'src'));
  await writeFile(join(root, 'built.js'), 'console.log(1)');
  return root;
}

describe('addVersion', () => {
  it('stores the built file and lists every version file in src/versions.ts', async () => {
    const root = await instance();
    await writeFile(join(root, 'versions', '0.1.0.txt'), 'old');
    await addVersion({ root, from: join(root, 'built.js'), version: '0.2.0' });
    expect(await readFile(join(root, 'versions', '0.2.0.txt'), 'utf8')).toBe('console.log(1)');
    const index = await readFile(join(root, 'src', 'versions.ts'), 'utf8');
    expect(index).toContain("'0.1.0': v0_1_0");
    expect(index).toContain("'0.2.0': v0_2_0");
    expect(index).toContain("from '../versions/0.2.0.txt'");
  });

  it('is a no-op for the same content and refuses to change a published version', async () => {
    const root = await instance();
    await addVersion({ root, from: join(root, 'built.js'), version: '0.2.0' });
    await addVersion({ root, from: join(root, 'built.js'), version: '0.2.0' });
    await writeFile(join(root, 'built.js'), 'console.log(2)');
    await expect(addVersion({ root, from: join(root, 'built.js'), version: '0.2.0' })).rejects.toThrow('0.2.0');
  });

  it('records the revision of the built-in text of each version', async () => {
    const root = await instance();
    await writeFile(join(root, 'versions', 'text-revisions.json'), '{"0.1.0":7}');
    await addVersion({ root, from: join(root, 'built.js'), version: '0.2.0' });
    expect(JSON.parse(await readFile(join(root, 'versions', 'text-revisions.json'), 'utf8'))).toEqual({ '0.1.0': 7, '0.2.0': CONSENT_TEXT_REVISION });
  });

  it('accepts only plain version numbers', async () => {
    const root = await instance();
    await expect(addVersion({ root, from: join(root, 'built.js'), version: '../x' })).rejects.toThrow('version');
  });
});

describe('reportStatus', () => {
  afterEach(() => vi.unstubAllGlobals());
  const entries = [
    { host: 'a.test', zone: 'a.test', version: '1.0.0' },
    { host: 'b.test', zone: 'b.test', version: '2.0.0' },
    { host: 'c.test', zone: 'c.test', version: '3.0.0' },
  ];

  it('prints expected and live version per host and flags a different version or a different file', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.startsWith('https://c.test')) throw new Error('down');
      const version = url.startsWith('https://a.test') || url.startsWith('https://d.test') ? '1.0.0' : '1.9.0';
      return new Response(url.startsWith('https://d.test') ? 'tampered' : `file ${version}`, { headers: { 'x-cookiestack': version } });
    });
    const d = { host: 'd.test', zone: 'd.test', version: '1.0.0' };
    const { lines, ok } = await reportStatus([...entries, d], '/_c/consent.js', async (version: string) => `file ${version}`);
    expect(lines).toEqual([
      'a.test\texpected 1.0.0\tlive 1.0.0',
      'b.test\texpected 2.0.0\tlive 1.9.0\tDIFFERENT',
      'c.test\texpected 3.0.0\tlive unreachable\tDIFFERENT',
      'd.test\texpected 1.0.0\tlive 1.0.0\tCONTENT DIFFERS',
    ]);
    expect(ok).toBe(false);
  });
});
