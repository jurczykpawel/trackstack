// The documentation keeps up with the product: the gate CI runs on every change, and what the pages point to.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { docsProblem } from '../scripts/docs-gate.ts';

const root = resolve(import.meta.dirname, '..');
const pages = execFileSync('git', ['ls-files', '*.md'], { cwd: root, encoding: 'utf8' }).trim().split('\n').filter((page) => !page.startsWith('test/'));

test('a product change needs a documentation page or a reason', () => {
  assert.match(docsProblem(['cli.ts'], 'Add a command')!, /cli\.ts/);
  assert.match(docsProblem(['gtm/web.json', 'CHANGELOG.md', 'test/gtm.test.ts'], '')!, /gtm\/web\.json/, 'the changelog and tests are not a page');
  assert.match(docsProblem(['cookiestack-edge/src/log.ts'], 'Docs: none')!, /reason/);
  assert.equal(docsProblem(['cli.ts', 'docs/client-setup.md'], ''), undefined);
  assert.equal(docsProblem(['packages/site-consent/src/core.ts', 'packages/site-consent/README.md'], ''), undefined);
  assert.equal(docsProblem(['cli.ts'], 'Split a function\n\nDocs: none — the output is the same\n'), undefined);
});

test('tests, tooling, library updates and documentation alone pass', () => {
  assert.equal(docsProblem(['test/cli.test.ts', 'scripts/build.ts', '.github/workflows/ci.yml', 'package.json', 'cookiestack-edge/package-lock.json', 'README.md'], ''), undefined);
});

test('every relative link and npm script in the documentation exists', () => {
  const scripts = (dir: string) => Object.keys(JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8')).scripts);
  const known = new Set(['.', 'cookiestack-edge', 'gtm-gateway'].flatMap(scripts));
  const wrong: string[] = [];
  for (const page of pages) {
    const text = readFileSync(join(root, page), 'utf8');
    for (const [, link] of text.matchAll(/\]\(([^)\s#]+)[^)]*\)/g)) if (!/^[a-z]+:/.test(link!) && !existsSync(join(root, dirname(page), link!))) wrong.push(`${page}: ${link}`);
    for (const [, name] of text.matchAll(/npm run ([a-z][\w:-]*)/g)) if (!known.has(name!)) wrong.push(`${page}: npm run ${name}`);
  }
  assert.deepEqual(wrong, []);
});
