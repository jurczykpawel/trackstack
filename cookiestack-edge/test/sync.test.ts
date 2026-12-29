import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { consentCspSources } from '../../packages/site-consent/src/csp';
import { createHandler } from '../src/handler';
import { loadInstance } from '../scripts/instance';
import { outdated, sync } from '../scripts/sync';
import { FILES } from '../src/versions';

const kit = new URL('../', import.meta.url).pathname;
const example = join(kit, '../test/fixtures/client');
const client = loadInstance(example);
const temp = () => mkdtempSync(join(tmpdir(), 'site-'));
const read = (dir: string, path: string) => readFileSync(join(dir, path), 'utf8');

/** The example client with one sentence of its banner changed. */
function reworded() {
  const dir = temp();
  cpSync(example, dir, { recursive: true, filter: (path) => !path.endsWith('/dist') });
  const file = join(dir, 'brands/example.json');
  writeFileSync(file, readFileSync(file, 'utf8').replace('only if you agree', 'only after you agree'));
  return dir;
}

describe('sync', () => {
  const hosts = client.entries.map(({ host }) => host);

  it.each(hosts)('writes for %s the file the Worker serves, without the path only the Worker answers', async (host) => {
    const repo = temp();
    expect(sync(client, host, repo)).toEqual(['public/_c/consent.js', 'src/trackstack.json']);
    const handler = createHandler({ entries: client.entries, files: FILES });
    const response = (await handler.fetch!(new Request(`https://${host}/_c/consent.js`) as never, {} as never, { passThroughOnException() {} } as never)) as Response;
    const served = await response.text();
    expect(served).toContain(',"forgetPath":"/_c/forget"');
    expect(read(repo, 'public/_c/consent.js')).toBe(served.replace(',"forgetPath":"/_c/forget"', ''));
  });

  it.each(hosts)('gives the build of %s only what its CSP needs', (host) => {
    const repo = temp();
    sync(client, host, repo);
    const saved = JSON.parse(read(repo, 'src/trackstack.json'));
    const { settings } = client.entries.find((entry) => entry.host === host)!;
    expect(consentCspSources(saved)).toEqual(consentCspSources(settings!));
    expect(Object.keys(saved).filter((key) => !['gtmId', 'gtmPath', 'tools', 'sgtmOrigins', 'umami'].includes(key))).toEqual([]);
    for (const other of hosts) expect(read(repo, 'src/trackstack.json')).not.toContain(`//${other}`);
  });

  it('writes nothing the second time', () => {
    const repo = temp();
    sync(client, 'example.org', repo);
    const past = new Date(0);
    utimesSync(join(repo, 'public/_c/consent.js'), past, past);
    expect(sync(client, 'example.org', repo)).toEqual([]);
    expect(statSync(join(repo, 'public/_c/consent.js')).mtime).toEqual(past);
  });

  it('takes another place for the copy', () => {
    const repo = temp();
    expect(sync(client, 'example.org', repo, '_c/consent.js')).toEqual(['_c/consent.js', 'src/trackstack.json']);
    expect(outdated(client, 'example.org', repo, '_c/consent.js')).toEqual([]);
  });

  it('shows an outdated copy after a sentence changed, until the next sync', () => {
    const repo = temp();
    sync(client, 'example.org', repo);
    const changed = loadInstance(reworded());
    expect(outdated(changed, 'example.org', repo)).toEqual(['public/_c/consent.js']);
    expect(outdated(changed, 'example.org', join(repo, 'public/_c/consent.js'))).toHaveLength(1);
    expect(sync(changed, 'example.org', repo)).toEqual(['public/_c/consent.js']);
    expect(outdated(changed, 'example.org', repo)).toEqual([]);
  });

  it('refuses a host without settings here and a repository that does not exist', () => {
    const withBare = { ...client, entries: [...client.entries, { host: 'bare.example.org', zone: 'example.org', version: client.instance.moduleVersion }] };
    expect(() => sync(withBare, 'other.test', temp())).toThrow('other.test: not a host of this instance');
    expect(() => sync(withBare, 'bare.example.org', temp())).toThrow('bare.example.org: in moduleOnlyHosts');
    expect(() => sync(client, 'example.org', join(temp(), 'typo'))).toThrow('typo');
  });

  it('runs from the command line, with exit code 1 for an outdated copy', () => {
    const repo = temp();
    const run = (command: string, instance: string, ...rest: string[]) =>
      spawnSync(process.execPath, ['--import', 'tsx', 'scripts/cli.ts', command, '--instance', instance, '--host', 'example.org', ...rest], { cwd: kit, encoding: 'utf8' });
    expect(run('sync', example, '--to', repo).stdout).toBe('written public/_c/consent.js\nwritten src/trackstack.json\n');
    expect(run('status', example, '--copies', repo)).toMatchObject({ status: 0, stdout: 'current\n' });
    expect(run('status', reworded(), '--copies', repo)).toMatchObject({ status: 1, stdout: 'OUTDATED public/_c/consent.js\n' });
  }, 30_000);
});
