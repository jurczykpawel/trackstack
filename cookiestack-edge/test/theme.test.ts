import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadInstance, servedFiles } from '../scripts/instance';
import { withSettings } from '../src/compose';

const example = new URL('../../test/fixtures/client/', import.meta.url).pathname;

/** The example client with `theme` in its first group. */
function themed(theme: unknown) {
  const dir = mkdtempSync(join(tmpdir(), 'theme-'));
  cpSync(example, dir, { recursive: true, filter: (path) => !path.endsWith('/dist') });
  const file = join(dir, 'brands/example.json');
  const brand = JSON.parse(readFileSync(file, 'utf8'));
  brand.groups[0].consent.theme = theme;
  writeFileSync(file, JSON.stringify(brand));
  return () => loadInstance(dir);
}

/** Runs a served file on a stand-in page and returns the style block it leaves; `own` is the page's block. */
function styles(theme: object | undefined, own?: string, readyState = 'complete') {
  type Block = { id: string; textContent: string; remove(): void };
  const head: Block[] = [];
  const later: (() => void)[] = [];
  const node = (id: string, textContent: string): Block => ({ id, textContent, remove() { head.splice(head.indexOf(this), 1); } });
  const document = {
    readyState,
    createElement: () => node('', ''),
    head: { prepend: (one: Block) => head.unshift(one), append: (one: Block) => head.push(one) },
    getElementById: (id: string) => head.find((one) => one.id === id),
    addEventListener: () => {},
  };
  const listen = (name: string, run: () => void) => name === 'DOMContentLoaded' && later.push(run);
  new Function('document', 'location', 'addEventListener', withSettings('', { theme, revision: 1 }, ['a.test']))(document, { hostname: 'a.test', search: '' }, listen);
  // The page's own block is parsed after the script.
  if (own !== undefined) head.push(node('visitor-prefs-styles', JSON.stringify(own)));
  for (const run of later) run();
  const blocks = head.filter((one) => one.id === 'visitor-prefs-styles');
  expect(blocks.length).toBeLessThan(2);
  return blocks[0] && (JSON.parse(blocks[0].textContent) as string);
}

describe('consent.theme', () => {
  it('becomes the banner variables, in a block that stays in the document', () => {
    const css = styles({ accent: '#1b2a6b', background: '#ffffff', text: '#202124', radius: 12 })!;
    expect(css).toMatch(/^:root\{--cc-[^{}]*\}$/);
    for (const rule of ['--cc-btn-primary-bg:#1b2a6b', '--cc-btn-primary-color:#ffffff', '--cc-bg:#ffffff', '--cc-primary-color:#202124', '--cc-btn-border-radius:12px', '--cc-modal-border-radius:12px']) expect(css).toContain(rule);
  });

  it('writes dark button text on a light accent and changes only what is named', () => {
    expect(styles({ accent: '#ffd400' })).toContain('--cc-btn-primary-color:#161a1c');
    expect(styles({ accent: '#ffd400' })).not.toContain('--cc-bg:');
    expect(styles({ radius: 0 })).not.toContain('--cc-btn-primary');
    expect(styles({ background: '#101418', text: '#f2f2f2' })).toContain('--cc-btn-primary-bg:#f2f2f2');
  });

  it('puts the page\'s own rules after its own, wherever the page block is', () => {
    const css = styles({ accent: '#1b2a6b' }, '#cc-main{--cc-btn-primary-bg:red}', 'loading')!;
    expect(css.indexOf('--cc-btn-primary-bg:red')).toBeGreaterThan(css.indexOf('--cc-btn-primary-bg:#1b2a6b'));
  });

  it('is not a setting of the module and leaves a file without it alone', () => {
    const served = withSettings('', { theme: { accent: '#1b2a6b' }, revision: 1 }, ['a.test']);
    expect(served).not.toContain('"theme"');
    expect(withSettings('', { revision: 1 }, ['a.test'])).not.toContain('visitor-prefs-styles');
    expect(styles(undefined)).toBeUndefined();
  });

  it('reaches the file of every host of the group', () => {
    const files = servedFiles(themed({ accent: '#1b2a6b' })());
    expect(files.get('shop.example.org')).toContain('--cc-btn-primary-bg:#1b2a6b');
    expect(files.get('example.org')).toContain('--cc-btn-primary-bg:#1b2a6b');
    expect(files.get('app.example.org')).not.toContain('#1b2a6b');
  });

  it.each<[string, object, RegExp]>([
    ['an accent no button text is readable on', { accent: '#7a7a7a' }, /theme\.accent #7a7a7a: .*4\.5:1/],
    ['text too close to the background', { text: '#999999' }, /theme\.text #999999 on background #ffffff: .*4\.5:1/],
    ['a dark background under the default text', { background: '#111111' }, /theme\.text .* on background #111111: .*4\.5:1/],
    ['a short colour', { accent: '#fff' }, /#rrggbb/],
    ['a colour name', { background: 'white' }, /#rrggbb/],
    ['a radius outside 0 to 32', { radius: 33 }, /radius/],
    ['a mistyped field', { acent: '#1b2a6b' }, /acent/],
  ])('rejects %s', (_name, theme, message) => {
    expect(themed(theme)).toThrow(message);
  });
});
