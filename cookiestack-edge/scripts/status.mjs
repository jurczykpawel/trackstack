// For every host of the instance: the version it should get, the one the live Worker answers with, and whether the served
// file is byte for byte versions/<version>.txt with the host's settings built in (a substituted or stale file shows up here even with the right header).
import { workerFile } from '../src/compose.ts';

export async function reportStatus(entries, path, expected) {
  const lines = [];
  for (const entry of entries) {
    const { host, version } = entry;
    const response = await fetch(`https://${host}${path}`).catch(() => null);
    const live = response ? (response.headers.get('x-cookiestack') ?? 'none') : 'unreachable';
    const same = response !== null && live === version && (await response.text()) === workerFile(await expected(version), entry);
    lines.push(`${host}\texpected ${version}\tlive ${live}${same ? '' : live === version ? '\tCONTENT DIFFERS' : '\tDIFFERENT'}`);
  }
  return { lines, ok: lines.every((line) => !/DIFFER/.test(line)) };
}
