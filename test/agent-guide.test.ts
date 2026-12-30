// What an AI agent of a client reads: the schemas of the instance files and the guide in skills/trackstack.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { loadInstance } from '../cookiestack-edge/scripts/instance.ts';
import { check } from '../operations.ts';
import { schemas } from '../scripts/schema.ts';

const root = resolve(import.meta.dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

test('the committed schemas match the code', () => {
  for (const [name, text] of Object.entries(schemas())) assert.equal(read(`schema/${name}.schema.json`), text, `${name}: run \`npm run schema\``);
});

test('every field of the schemas is described', () => {
  const bare: string[] = [];
  const walk = (node: any, at: string) => {
    if (!node || typeof node !== 'object') return;
    for (const [name, field] of Object.entries<any>(node.properties ?? {})) if (!field.description) bare.push(`${at}.${name}`);
    for (const [key, value] of Object.entries(node)) walk(value, key === 'properties' ? at : `${at}.${key}`);
  };
  for (const [name, text] of Object.entries(schemas())) walk(JSON.parse(text), name);
  assert.deepEqual(bare, []);
});

/** A fragment of a brand file laid over the whole one: objects merge, lists are replaced, these two are matched by a key. */
const MATCHED: Record<string, string> = { groups: 'id', tracking: 'source_brand' };
function merge(base: any, change: any, key?: string): any {
  if (key) return [...base.map((one: any) => merge(one, change.find((found: any) => found[key] === one[key]) ?? {})), ...change.filter((found: any) => !base.some((one: any) => one[key] === found[key]))];
  if (!change || typeof change !== 'object' || Array.isArray(change)) return change;
  return Object.fromEntries(Object.entries({ ...base, ...change }).map(([name, value]) => [name, name in change ? merge(base?.[name], change[name], MATCHED[name]) : value]));
}

test('every example of the agent guide passes check', () => {
  const examples = [...read('skills/trackstack/SKILL.md').matchAll(/<example>([\s\S]*?)<\/example>/g)].map(([, text]) => text!);
  assert.equal(examples.length, 4);
  for (const [number, example] of examples.entries()) {
    const fragments = [...example.matchAll(/```json\n([\s\S]*?)```/g)];
    assert.ok(fragments.length, `example ${number + 1} has no JSON`);
    let from = 0;
    for (const fragment of fragments) {
      const lead = example.slice(from, fragment.index);
      from = fragment.index + fragment[0].length;
      const dir = mkdtempSync(join(tmpdir(), 'guide-'));
      try {
        cpSync(join(root, 'examples/client'), dir, { recursive: true, filter: (path) => !path.endsWith('/dist') });
        // As after a publication: only then `check` knows who was already asked, and about which texts.
        writeFileSync(join(dir, 'consent-lock.json'), JSON.stringify(loadInstance(dir).asked));
        const file = join(dir, 'brands', 'example.json');
        writeFileSync(file, JSON.stringify(merge(JSON.parse(readFileSync(file, 'utf8')), JSON.parse(fragment[1]!))));
        const sameMeaning = lead.includes('--same-meaning');
        if (sameMeaning) assert.match(check(dir).problems.join(), /texts of the consent purposes changed/);
        assert.deepEqual(check(dir, { sameMeaning }).problems, [], `example ${number + 1}`);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  }
});

test('every example instance passes check, one of them on your own server', () => {
  const names = readdirSync(join(root, 'examples'));
  assert.ok(names.includes('server'));
  // The command, because only it accepts "new" for what publish will make.
  for (const name of names) assert.match(execFileSync(join(root, 'node_modules/.bin/tsx'), ['cli.ts', 'check', '--instance', join('examples', name)], { cwd: root, encoding: 'utf8' }), /^ok$/m, name);
});
