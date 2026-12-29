import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ownHome } from './issuer.ts';
import { serviceAccountKey } from '../gtm/api.js';
import { main } from '../gtm/cli.js';
import { applyContainer, describe, diff, loadTemplate, loadTracking, planContainer, trackingOf, Brand, type Op, type State } from '../gtm/lib.js';

const fixture = (name: string): State => JSON.parse(readFileSync(new URL(`./fixtures/gtm/${name}`, import.meta.url), 'utf8'));
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const SECRET = 'EAAfake-secret-token-0123456789';
const EXAMPLE = 'test/fixtures/client';
const brands = loadTracking(EXAMPLE);
const loadBrand = (name: string) => brands.get(name)!;
// The recorded containers were made for brands without conversions, so the example's own conversion list is left out.
const plain = Brand.parse({ ...loadBrand('example'), conversions: [] });
const web = () => loadTemplate('web', plain, {});

test('web container that already follows the template has no differences', () => {
  assert.deepEqual(diff(web(), fixture('example-web-v3.json')), []);
});

test('Meta tag moved to All Pages and a missing variable are reported by name', () => {
  const live = clone(fixture('example-web-v3.json'));
  live.tag!.find((t) => t.name === 'Meta Pixel - PageView (marketing consent)')!.firingTriggerId = ['2147479553'];
  live.variable = live.variable!.filter((v) => v.name !== 'Const - Pixel ID');
  const ops = diff(web(), live).map((o) => `${o.action} ${o.kind} ${o.name} ${(o.keys ?? []).join()}`);
  assert.deepEqual(ops, [
    'create variable Const - Pixel ID ',
    'update tag Meta Pixel - PageView (marketing consent) firingTriggerId',
  ]);
});

test('an empty container gets every template entity created', () => {
  const want = web();
  const ops = diff(want, {});
  assert.equal(ops.length, Object.values(want).flat().length);
  assert.ok(ops.every((o) => o.action === 'create'));
});

const testBrand = Brand.parse({
  source_brand: 'trackstack-test', label: 'TrackStack test', domain: 'trackstack-test.invalid', web: 'GTM-TST111', server: 'GTM-TST222',
  ga4_measurement_id: 'G-TSTEST0001', meta_pixel_id: '1000000000000001', capi_token_entry: 'Meta CAPI Token - Example', retire: { tag: ['FB - Pixel Base'] },
  conversions: [{ event: 'generate_lead', meta: 'Lead', params: { value: '{{DLV - ecommerce.value}}', currency: 'PLN', content_name: '{{_event}}' } }], block: ['Block - test panels'],
});

test('every brand gives all Google tags the server URL on Initialization, before a converted GA4 property can send page_view', () => {
  for (const brand of brands.values()) {
    const { tag, customTemplate } = loadTemplate('web', brand, {});
    const own = tag!.find((t) => t.type === 'cvt:TrackStack - server URL')!;
    assert.deepEqual(own.firingTriggerId, ['Initialization - All Pages']);
    assert.equal(own.parameter[0].value, '{{Const - Server Container URL}}');
    assert.match(customTemplate!.find((t) => t.name === 'TrackStack - server URL')!.templateData, /gtagSet\(\{ server_container_url: data\.serverUrl \}\)/);
  }
});

test('the server template carries the token only as a secret value', () => {
  const brand = testBrand;
  const server = loadTemplate('server', brand, { capi_token: SECRET });
  const token = server.variable!.find((v) => v.name === 'Const - Meta CAPI Token TrackStack test')!;
  assert.equal(token.parameter[0].value, SECRET);
  assert.ok(!JSON.stringify(loadTemplate('web', brand, {})).includes(SECRET));
});

function instanceOf(...tracking: Brand[]) {
  const dir = mkdtempSync(join(tmpdir(), 'gtm-instance-'));
  mkdirSync(join(dir, 'brands'));
  writeFileSync(join(dir, 'brands', 'test.json'), JSON.stringify({ tracking }));
  return dir;
}

// Minimal in-memory GTM API: records every call so the tests can assert what was touched.
function fakeApi(live: State, seed = false) {
  const calls: string[] = [];
  const store: Record<string, any[]> = {};
  let n = 100;
  const endpoints: Record<string, string> = { tag: 'tags', trigger: 'triggers', variable: 'variables', template: 'templates', builtInVariable: 'built_in_variables', client: 'clients' };
  if (seed) for (const [k, list] of Object.entries(live)) if (endpoints[k === 'customTemplate' ? 'template' : k]) store[k === 'customTemplate' ? 'template' : k] = (list as any[]).map((e) => ({ ...e, path: `c/workspaces/2/${endpoints[k === 'customTemplate' ? 'template' : k]}/${e[`${k === 'customTemplate' ? 'template' : k}Id`]}` }));
  const api = async (method: string, path: string, body?: any) => {
    calls.push(`${method} ${path}`);
    if (path.endsWith('/versions:live')) return live;
    if (path.endsWith('/workspaces')) return method === 'GET'
      ? { workspace: [{ name: 'Default Workspace', path: 'c/workspaces/1' }] }
      : { name: body.name, path: 'c/workspaces/2' };
    if (path.endsWith(':create_version')) return { containerVersion: { path: 'c/versions/9' }, compilerError: false };
    if (path.endsWith(':publish')) return {};
    if (method === 'PUT') return body;
    if (method === 'DELETE') {
      const d = path.match(/workspaces\/2\/([a-z_]+)\/(\d+)$/)!;
      for (const list of Object.values(store)) list.splice(0, list.length, ...list.filter((e) => e.path !== path));
      return d && {};
    }
    const m = path.match(/workspaces\/2\/([a-z_]+)(\?type=(\w+))?$/);
    if (!m) throw new Error(`unexpected ${method} ${path}`);
    const key = { built_in_variables: 'builtInVariable', templates: 'template', variables: 'variable', triggers: 'trigger', tags: 'tag', clients: 'client' }[m[1]]!;
    if (method === 'GET') return { [key]: store[key] ?? [] };
    const item = { ...(body ?? { type: m[3] }), path: `c/workspaces/2/${m[1]}/${++n}`, [`${key}Id`]: String(n), containerId: 'c' };
    (store[key] ??= []).push(item);
    return item;
  };
  return { api, calls };
}

test('apply works in its own workspace and does not publish without the flag', async () => {
  const { api, calls } = fakeApi({});
  await applyContainer(api, 'c', web(), { publish: false, stamp: '2026-12-15' });
  assert.ok(calls.some((c) => c.startsWith('POST c/workspaces/2/tags')));
  assert.ok(!calls.some((c) => c.includes('workspaces/1')), 'Default Workspace untouched');
  assert.ok(!calls.some((c) => c.includes(':create_version') || c.includes(':publish')));
});

test('apply publishes the version of its own workspace only with the flag', async () => {
  const { api, calls } = fakeApi({});
  await applyContainer(api, 'c', web(), { publish: true, stamp: '2026-12-15' });
  assert.ok(calls.includes('POST c/workspaces/2:create_version'));
  assert.ok(calls.includes('POST c/versions/9:publish'));
  assert.ok(!calls.some((c) => c.includes('workspaces/1')));
});

test('apply does nothing when the container matches the template', async () => {
  const { api, calls } = fakeApi(fixture('example-web-v3.json'));
  const result = await applyContainer(api, 'c', web(), { publish: true, stamp: '2026-12-15' });
  assert.deepEqual(result.ops, []);
  assert.deepEqual(calls, ['GET c/versions:live']);
  assert.deepEqual(await planContainer(api, 'c', web()), []);
});


const server = (secret = SECRET) => loadTemplate('server', testBrand, { capi_token: secret });

test('server container created by apply has no differences (recorded after the live apply)', () => {
  assert.deepEqual(diff(server(), fixture('test-server-applied.json')), []);
  assert.deepEqual(diff(loadTemplate('web', testBrand, {}), fixture('test-web-applied.json')), []);
});

test('server trigger on the empty measurement_id field and an optional ad consent are reported', () => {
  const live = clone(fixture('test-server-applied.json'));
  const trigger = live.trigger!.find((t) => t.name === 'TrackStack test - All Events')!;
  trigger.filter[0].parameter[0].value = '{{EVD - Measurement ID}}';
  const tag = live.tag!.find((t) => t.name === 'TrackStack test - Facebook Conversion API')!;
  tag.parameter.find((p: any) => p.key === 'adStorageConsent').value = 'optional';
  assert.deepEqual(diff(server(), live).map((o) => `${o.kind} ${o.name} ${o.keys}`), [
    'trigger TrackStack test - All Events filter',
    'tag TrackStack test - Facebook Conversion API parameter',
  ]);
});

test('plan exits 2 on differences, 0 without them, and never prints the token', async () => {
  const lives: Record<string, State> = { 'accounts/1/containers/W': fixture('test-web-applied.json'), 'accounts/1/containers/S': clone(fixture('test-server-applied.json')) };
  const api = async (_m: string, path: string) => {
    if (path === 'accounts') return { account: [{ path: 'accounts/1' }] };
    if (path === 'accounts/1/containers') return { container: [{ publicId: testBrand.web, path: 'accounts/1/containers/W', name: 'w' }, { publicId: testBrand.server, path: 'accounts/1/containers/S', name: 's' }] };
    return lives[path.replace('/versions:live', '')];
  };
  const instance = instanceOf(testBrand);
  const run = async () => {
    const lines: string[] = [];
    const code = await main(['plan', 'trackstack-test', '--instance', instance], { api: () => api, secret: () => SECRET, out: (l) => lines.push(l), stamp: 'x' });
    return { code, text: lines.join('\n') };
  };
  assert.equal((await run()).code, 0);
  const token = lives['accounts/1/containers/S'].variable!.find((v) => v.name.startsWith('Const - Meta CAPI Token'))!;
  token.parameter[0].value = 'EAAold-token-9999999999';
  const { code, text } = await run();
  assert.equal(code, 2);
  assert.match(text, /~ variable "Const - Meta CAPI Token TrackStack test"/);
  assert.ok(!text.includes(SECRET) && !text.includes('EAAold'));
});

test('--only limits plan to one container, skips brands without it and rejects other values', async () => {
  const read: string[] = [];
  const api = async (_m: string, path: string) => {
    if (path === 'accounts') return { account: [{ path: 'accounts/1' }] };
    if (path === 'accounts/1/containers') return { container: [{ publicId: testBrand.web, path: 'accounts/1/containers/W', name: 'w' }, { publicId: testBrand.server, path: 'accounts/1/containers/S', name: 's' }] };
    read.push(path.split('/')[3]);
    return path.includes('/W') ? fixture('test-web-applied.json') : fixture('test-server-applied.json');
  };
  const instance = instanceOf(testBrand, loadBrand('example-app'));
  const run = async (...argv: string[]) => { const lines: string[] = []; await main(['plan', ...argv, '--instance', instance], { api: () => api, secret: () => SECRET, out: (l) => lines.push(l), stamp: 'x' }); return lines.join('\n'); };
  await run('trackstack-test', '--only', 'web');
  assert.deepEqual([...new Set(read)], ['W']);
  read.length = 0;
  assert.match(await run('trackstack-test', '--only', 'server'), /== trackstack-test server/);
  assert.deepEqual([...new Set(read)], ['S']);
  assert.match(await run('example-app', '--only', 'server'), /example-app: no server container, skipped/);
  await assert.rejects(run('trackstack-test', '--only', 'both'), /Usage/);
  await assert.rejects(run('trackstack-test', '--only'), /Usage/);
});

const OLD_TAG = { name: 'FB - Pixel Base', type: 'html', tagId: '900', firingTriggerId: ['2147479553'], parameter: [] };
const OLD_TRIGGER = { name: 'Old consent change', type: 'customEvent', triggerId: '901' };
const withOld = () => { const l = clone(fixture('example-web-v3.json')); l.tag!.push(OLD_TAG); l.trigger!.push(OLD_TRIGGER); return l; };
const brandWith = (extra: Record<string, unknown>): Brand => ({ ...plain, ...extra }) as Brand;
const retireTag = { retire: { tag: ['FB - Pixel Base', 'Not in this container'], trigger: [] } };
const lead = { conversions: [{ event: 'generate_lead', meta: 'Lead' }, { event: 'content_download', meta: 'Lead', name: 'Content Download' }] };
const listed = (ops: Op[]) => ops.map(describe);

test('plan lists the tags a brand retires and ignores names that do not exist', async () => {
  const ops = await planContainer(async () => withOld(), 'c', loadTemplate('web', plain, {}), retireTag.retire);
  assert.deepEqual(listed(ops), ['- tag "FB - Pixel Base"']);
});

test('a trigger that nothing uses anymore stays unless the brand names it', async () => {
  const run = async (retire: Brand['retire']) => listed(await planContainer(async () => withOld(), 'c', loadTemplate('web', plain, {}), retire));
  assert.deepEqual(await run({ tag: [], trigger: [] }), []);
  assert.deepEqual(await run({ tag: [], trigger: ['Old consent change'] }), ['- trigger "Old consent change"']);
});

test('every conversion gets a Meta Pixel tag with the PageView consent and a stable event ID', () => {
  const want = loadTemplate('web', brandWith(lead), {});
  const pageView = want.tag!.find((t) => t.name === 'Meta Pixel - PageView (marketing consent)')!;
  const names = want.tag!.map((t) => t.name);
  assert.ok(names.includes('Meta Pixel - Lead (marketing consent)') && names.includes('Meta Pixel - Content Download (marketing consent)'));
  const tag = want.tag!.find((t) => t.name === 'Meta Pixel - Content Download (marketing consent)')!;
  assert.deepEqual(tag.consentSettings, pageView.consentSettings);
  const param = (key: string) => tag.parameter.find((p: any) => p.key === key).value;
  assert.equal(param('standardEventName'), 'Lead');
  assert.equal(param('eventId'), '{{Example - Event ID}}');
  assert.deepEqual(tag.firingTriggerId, ['Example - content_download']);
  assert.ok(want.trigger!.some((t) => t.name === 'Example - content_download'));
  assert.deepEqual(diff(loadTemplate('web', brandWith({ conversions: [] }), {}), fixture('example-web-v3.json')), []);
});

test('apply creates the conversion tags before it removes the retired ones, in its own workspace', async () => {
  const { api, calls } = fakeApi(withOld(), true);
  const brand = brandWith({ ...lead, retire: { tag: ['FB - Pixel Base'], trigger: ['Old consent change'] } });
  const result = await applyContainer(api, 'c', loadTemplate('web', brand, {}), { publish: false, stamp: '2026-12-15' }, brand.retire);
  assert.ok(listed(result.ops).includes('- tag "FB - Pixel Base"'));
  const at = (re: RegExp) => calls.findIndex((c) => re.test(c));
  assert.ok(at(/^POST c\/workspaces\/2\/tags/) >= 0);
  assert.ok(at(/^POST c\/workspaces\/2\/tags/) < at(/^DELETE .*\/tags\/900$/));
  assert.ok(at(/^DELETE .*\/tags\/900$/) < at(/^DELETE .*\/triggers\/901$/));
  assert.ok(!calls.some((c) => c.includes('workspaces/1')));
});

const withParams = {
  block: ['Block - panels'],
  conversions: [
    { event: 'purchase', meta: 'Purchase', params: { value: '{{DLV - ecommerce.value}}', currency: 'PLN', content_name: '{{_event}}' } },
    { event: 'view_item', meta: 'ViewContent', params: { value: '{{DLV - ecommerce.value}}' } },
  ],
};
const props = (tag: any) => tag.parameter.find((p: any) => p.key === 'objectPropertyList').list.map((r: any) => r.map.map((m: any) => m.value));

test('conversion params become Meta event properties and each dataLayer variable is created once', () => {
  const want = loadTemplate('web', brandWith(withParams), {});
  assert.deepEqual(props(want.tag!.find((t) => t.name === 'Meta Pixel - Purchase (marketing consent)')), [['value', '{{DLV - ecommerce.value}}'], ['currency', 'PLN'], ['content_name', '{{_event}}']]);
  const dlv = want.variable!.filter((v) => v.name === 'DLV - ecommerce.value');
  assert.equal(dlv.length, 1);
  assert.deepEqual(dlv[0].parameter.find((p: any) => p.key === 'name').value, 'ecommerce.value');
  assert.ok(!want.variable!.some((v) => v.name === 'DLV - PLN' || v.name === 'DLV - _event'));
  assert.equal(want.tag!.find((t) => t.name === 'Meta Pixel - PageView (marketing consent)')!.parameter.some((p: any) => p.key === 'objectPropertyList'), false);
});

test('block triggers go on PageView and every conversion tag, and plan compares them by name', async () => {
  const want = loadTemplate('web', brandWith(withParams), {});
  const metaTags = want.tag!.filter((t) => /^(Meta Pixel|GA4 Event) - /.test(t.name) && t.name.endsWith('(marketing consent)'));
  assert.equal(metaTags.length, 6);
  assert.ok(metaTags.every((t) => JSON.stringify(t.blockingTriggerId) === '["Block - panels"]'));
  const live = clone(fixture('example-web-v3.json'));
  live.trigger!.push({ name: 'Block - panels', type: 'pageview', triggerId: '777' });
  for (const pv of live.tag!.filter((t) => /PageView \(marketing consent\)$/.test(t.name))) pv.blockingTriggerId = ['777'];
  const ops = diff(loadTemplate('web', brandWith({ block: withParams.block }), {}), live);
  assert.deepEqual(ops, []);
  const open = diff(loadTemplate('web', brandWith({ block: ['Block - panels'] }), {}), fixture('example-web-v3.json'));
  assert.deepEqual(open.map((o) => `${o.name} ${o.keys}`), ['Meta Pixel - PageView (marketing consent) blockingTriggerId', 'GA4 Event - PageView (marketing consent) blockingTriggerId']);
});

test('apply resolves the block trigger name to the id of the live trigger', async () => {
  const live = withOld();
  live.trigger!.push({ name: 'Block - panels', type: 'pageview', triggerId: '777' });
  const { api, calls } = fakeApi(live, true);
  await applyContainer(api, 'c', loadTemplate('web', brandWith(withParams), {}), { publish: false, stamp: '2026-12-15' });
  assert.ok(calls.some((c) => c.startsWith('POST c/workspaces/2/tags')));
  assert.ok(calls.some((c) => c.startsWith('PUT ') && c.includes('/tags/')), 'the PageView tag is updated with the block trigger');
});

test('PageView and every conversion also go to the server container with the id of their Meta tag, under the same trigger, block and consent', () => {
  const want = loadTemplate('web', brandWith(withParams), {});
  const pair = (ga: string, meta: string, id: string) => {
    const g = want.tag!.find((t) => t.name === `GA4 Event - ${ga} (marketing consent)`)!, m = want.tag!.find((t) => t.name === `Meta Pixel - ${ga} (marketing consent)`)!;
    const value = (t: any, key: string) => t.parameter.find((p: any) => p.key === key).value;
    assert.equal(g.type, 'gaawe');
    assert.equal(value(g, 'eventName'), meta);
    const row = (k: string) => g.parameter.find((p: any) => p.key === 'eventSettingsTable').list.find((r: any) => r.map[0].value === k).map[1].value;
    assert.equal(row('meta_event_id'), id);
    for (const k of ['server_container_url', 'transport_url']) assert.equal(row(k), '{{Const - Server Container URL}}', `${k} on the event: it fires before the Google Tag config applies`);
    assert.equal(value(m, 'eventId'), id);
    for (const k of ['firingTriggerId', 'blockingTriggerId', 'consentSettings']) assert.deepEqual(g[k], m[k], k);
  };
  pair('PageView', 'PageView', '{{Example - PageView ID}}');
  pair('Purchase', 'Purchase', '{{Example - Event ID}}');
  assert.ok(!JSON.stringify(want.tag!.find((t) => t.name === 'Google Tag - GA4 (server-side)')).includes('event_id'), 'gtag drops event_id, so the config does not carry it');
  assert.ok(!loadTemplate('web', brandWith({ ...withParams, server: undefined }), {}).tag!.some((t) => t.type === 'gaawe'), 'no server container, no server events');
});

test('the CAPI tag takes event_id from meta_event_id and only events that carry it reach it', () => {
  const s = loadTemplate('server', testBrand, { capi_token: SECRET });
  const list = s.tag!.find((t) => t.name === 'TrackStack test - Facebook Conversion API')!.parameter.find((p: any) => p.key === 'serverEventDataList').list;
  assert.deepEqual(list[0].map.map((m: any) => m.value), ['event_id', '{{EVD - meta_event_id}}']);
  assert.ok(s.variable!.some((v) => v.name === 'EVD - meta_event_id'));
  assert.ok(JSON.stringify(s.trigger!.find((t) => t.name === 'TrackStack test - All Events')!.filter).includes('{{EVD - meta_event_id}}'));
});

test('GA4 - Forward Events is blocked for events that carry meta_event_id', () => {
  const s = loadTemplate('server', testBrand, { capi_token: SECRET });
  assert.deepEqual(s.tag!.find((t) => t.name === 'GA4 - Forward Events')!.blockingTriggerId, ['Has Meta event ID']);
  assert.ok(JSON.stringify(s.trigger!.find((t) => t.name === 'Has Meta event ID')!.filter).includes('{{EVD - meta_event_id}}'));
});

test('a missing meta_event_id does not count as having one', () => {
  for (const brand of [testBrand, wirLike()]) {
    const s = loadTemplate('server', brand, { capi_token: SECRET });
    // GTM compares a missing value as the text "undefined"; every filter of a trigger has to hold.
    const matches = (name: string, id: string) => named(s, 'trigger', name).filter
      .map((f: any) => f.parameter.map((p: any) => [p.key, p.value]))
      .map(Object.fromEntries)
      .filter((p: any) => p.arg0 === '{{EVD - meta_event_id}}')
      .every((p: any) => new RegExp(p.arg1).test(id) !== (p.negate === 'true'));
    for (const name of ['Has Meta event ID', `${brand.label} - All Events`]) {
      for (const id of ['undefined', 'null', '']) assert.equal(matches(name, id), false, `${name}: "${id}"`);
      for (const id of ['purchase_cs_1', 'null_1', 'x.undefined']) assert.equal(matches(name, id), true, `${name}: "${id}"`);
    }
  }
});

test('spa_page_event adds a PageView on every navigation, with a new event ID, its GA4 twin and the same consent', () => {
  const want = loadTemplate('web', brandWith({ spa_page_event: 'virtual_page_view' }), {});
  const meta = want.tag!.find((t) => t.name === 'Meta Pixel - PageView (view transition) (marketing consent)')!;
  const ga = want.tag!.find((t) => t.name === 'GA4 Event - PageView (view transition) (marketing consent)')!;
  const value = (t: any, key: string) => t.parameter.find((p: any) => p.key === key).value;
  assert.deepEqual(meta.firingTriggerId, ['Example - virtual_page_view']);
  assert.ok(want.trigger!.some((t) => t.name === 'Example - virtual_page_view'));
  assert.equal(value(meta, 'standardEventName'), 'PageView');
  assert.equal(value(meta, 'eventId'), '{{Example - Event ID}}');
  assert.equal(value(ga, 'eventName'), 'PageView');
  assert.equal(meta.tagFiringOption, undefined);
  assert.deepEqual(ga.consentSettings, want.tag!.find((t) => t.name === 'Meta Pixel - PageView (marketing consent)')!.consentSettings);
  assert.equal(want.tag!.find((t) => t.name === 'Meta Pixel - PageView (marketing consent)')!.firingTriggerId[0], 'Example - marketing consent granted', 'the first load keeps its own PageView');
});

test('a Meta event name outside the standard ones becomes a custom event, also for the server twin', () => {
  const want = loadTemplate('web', brandWith({ conversions: [{ event: 'outbound_click', meta: 'ShopClick', params: { link_domain: '{{DLV - link_domain}}' } }] }), {});
  const tag = want.tag!.find((t) => t.name === 'Meta Pixel - ShopClick (marketing consent)')!;
  const value = (t: any, key: string) => t.parameter.find((p: any) => p.key === key)?.value;
  assert.equal(value(tag, 'eventName'), 'custom');
  assert.equal(value(tag, 'customEventName'), 'ShopClick');
  assert.equal(value(tag, 'standardEventName'), undefined);
  assert.equal(value(want.tag!.find((t) => t.name === 'GA4 Event - ShopClick (marketing consent)')!, 'eventName'), 'ShopClick');
});

test('a brand without spa_page_event gets no navigation PageView', () => {
  assert.ok(!loadTemplate('web', brandWith(lead), {}).tag!.some((t) => t.name.includes('view transition')));
});

test('a conversion with `ga4` also sends that event to Google Analytics, after analytics consent and without the Meta event ID', () => {
  const want = loadTemplate('web', brandWith({ conversions: [{ event: 'signup', meta: 'Lead', ga4: 'generate_lead' }] }), {});
  const tag = named(want, 'tag', 'GA4 Event - signup → generate_lead');
  assert.deepEqual(tag.firingTriggerId, ['Example - signup']);
  assert.deepEqual(tag.consentSettings, named(want, 'tag', 'Google Tag - GA4 (server-side)').consentSettings);
  assert.equal(tag.parameter.find((p: any) => p.key === 'eventName').value, 'generate_lead');
  assert.doesNotMatch(JSON.stringify(tag), /meta_event_id/);
  const without = loadTemplate('web', brandWith({ conversions: [{ event: 'signup', meta: 'Lead' }] }), {});
  assert.deepEqual(want.tag!.filter((t) => t !== tag), without.tag);
});

test('`ga4_params` go with the Google Analytics event only, and their dataLayer variables are created', () => {
  const ga4_params = { value: '{{DLV - ecommerce.value}}', transaction_id: '{{DLV - ecommerce.transaction_id}}' };
  const want = loadTemplate('web', brandWith({ conversions: [{ event: 'purchase', meta: 'Purchase', ga4: 'purchase', ga4_params }] }), {});
  const sent = named(want, 'tag', 'GA4 Event - purchase → purchase').parameter.find((p: any) => p.key === 'eventSettingsTable').list.map((l: any) => l.map.map((p: any) => p.value));
  assert.deepEqual(sent.slice(0, 2), Object.entries(ga4_params));
  assert.equal(want.variable!.filter((v) => v.name === 'DLV - ecommerce.transaction_id').length, 1);
  assert.doesNotMatch(JSON.stringify(named(want, 'tag', 'Meta Pixel - Purchase (marketing consent)')), /transaction_id/);
});

test('a conversion with `when` adds a second trigger condition, and two with the same event get their own triggers and tags', () => {
  const when = (value: string) => ({ key: 'event_name', value });
  const want = loadTemplate('web', brandWith({ conversions: [
    { event: 'site_event', meta: 'ViewContent', when: when('view_item') },
    { event: 'site_event', meta: 'Lead', when: when('generate_lead') },
  ] }), {});
  const triggers = want.trigger!.filter((t) => t.name.startsWith('Example - site_event'));
  assert.deepEqual(triggers.map((t) => t.name), ['Example - site_event view_item', 'Example - site_event generate_lead']);
  // The Tag Manager API answers 400 to a custom event trigger with more than one customEventFilter.
  assert.equal(triggers[0].customEventFilter.length, 1);
  assert.deepEqual(triggers[0].filter[0].parameter.map((p: any) => p.value), ['{{DLV - event_name}}', 'view_item']);
  assert.equal(want.variable!.filter((v) => v.name === 'DLV - event_name').length, 1);
  const fires = (n: string) => want.tag!.find((t) => t.name === `Meta Pixel - ${n} (marketing consent)`)!.firingTriggerId;
  assert.deepEqual([fires('ViewContent'), fires('Lead')], [['Example - site_event view_item'], ['Example - site_event generate_lead']]);
  assert.equal(loadTemplate('web', brandWith({ conversions: [{ event: 'x', meta: 'Lead' }] }), {}).trigger!.find((t) => t.name === 'Example - x')!.customEventFilter.length, 1);
});

const wirLike = () => Brand.parse({ ...loadBrand('example'), label: 'X', conversions: [
  { event: 'view_item', meta: 'ViewContent', params: { value: '{{DLV - ecommerce.value}}' }, twin: ['value'] },
  { event: 'purchase', meta: 'Purchase', twin: false },
], capi: { origin: 'https://shop.example.org', block: ['X - main'], params: { generateFbp: false } }, ga4_exclude: { key: 'visitorType', value: 'administrator' } });
const named = (s: any, kind: string, name: string) => s[kind].find((e: any) => e.name === name);

test('a conversion can skip its server twin or give it some of its params', () => {
  const web = loadTemplate('web', wirLike(), {});
  assert.equal(named(web, 'tag', 'GA4 Event - Purchase (marketing consent)'), undefined);
  assert.ok(named(web, 'tag', 'Meta Pixel - Purchase (marketing consent)'));
  const sent = named(web, 'tag', 'GA4 Event - ViewContent (marketing consent)').parameter.find((p: any) => p.key === 'eventSettingsTable').list.map((r: any) => r.map[0].value);
  assert.deepEqual(sent, ['meta_event_id', 'value', 'server_container_url', 'transport_url']);
});

test('excluded visitors do not get the Google Tag', () => {
  const web = loadTemplate('web', wirLike(), {});
  assert.deepEqual(named(web, 'tag', 'Google Tag - GA4 (server-side)').blockingTriggerId, ['X - GA4 excluded visitor']);
});

test('a brand CAPI tag limited to one origin sends that origin as the source address', () => {
  const server = loadTemplate('server', wirLike(), { capi_token: 't' });
  const tag = named(server, 'tag', 'X - Facebook Conversion API');
  assert.deepEqual(tag.blockingTriggerId, ['X - main', 'X - CAPI outside origin', 'X - CAPI without event ID']);
  const missing = new RegExp(named(server, 'trigger', 'X - CAPI without event ID').filter[0].parameter[1].value);
  assert.match('undefined', missing);
  assert.doesNotMatch('purchase_cs_1', missing);
  assert.equal(tag.parameter.find((p: any) => p.key === 'generateFbp').value, 'false');
  const data = Object.fromEntries(tag.parameter.find((p: any) => p.key === 'serverEventDataList').list.map((r: any) => [r.map[0].value, r.map[1].value]));
  assert.equal(data.event_source_url, 'https://shop.example.org/');
  assert.equal(data.referrer_url, '{{EVD - X empty}}');
  const allowed = new RegExp(named(server, 'trigger', 'X - CAPI outside origin').filter[0].parameter[1].value);
  for (const url of ['https://shop.example.org/pl/p/a', 'https://shop.example.org']) assert.match(url, allowed);
  for (const url of ['https://example.org/', 'https://shop.example.org.evil.com/', 'undefined']) assert.doesNotMatch(url, allowed);
});

test('a mistyped field, also a nested one, and a repeated source_brand are reported', () => {
  const entry = { ...plain, retire: { tags: [] } };
  const { problems } = trackingOf([{ file: 'a.json', tracking: [{ ...plain, blok: [] }, entry] }, { file: 'b.json', tracking: [plain, plain] }]);
  assert.match(problems.join('\n'), /a\.json: tracking\[0\][\s\S]*blok[\s\S]*a\.json: tracking\[1\][\s\S]*tags[\s\S]*b\.json: tracking\[1\]: source_brand "example" is used twice/);
});

test('the command asks for an instance and a brand it has', async () => {
  const run = (...argv: string[]) => main(argv, { api: () => async () => ({}), secret: () => '', out: () => {}, stamp: 'x' });
  await assert.rejects(run('plan', 'example'), /Usage/);
  await assert.rejects(run('plan', 'nobody', '--instance', EXAMPLE), /nobody: not in the tracking/);
});

test('the service account key comes from the environment, and no Vaultwarden entry is assumed', () => {
  assert.equal(serviceAccountKey({ GTM_SA_KEY: '{"a":1}' }), '{"a":1}');
  assert.throws(() => serviceAccountKey({}), /GTM_SA_KEY.*GTM_SA_BW_ENTRY/);
});

test('apply --publish for a second domain stops before Google is asked; plan and apply alone are free', async () => {
  ownHome();
  const brand = (source_brand: string, domain: string) => ({ ...plain, source_brand, domain });
  const instance = instanceOf(brand('one', 'first.org'), brand('two', 'second.org'));
  const fake = fakeApi({}), calls: string[] = [];
  const api = async (method: string, path: string, body?: unknown) => {
    calls.push(path);
    if (path === 'accounts') return { account: [{ path: 'accounts/1' }] };
    if (path === 'accounts/1/containers') return { container: [{ publicId: plain.web, path: 'c', name: 'web' }] };
    return fake.api(method, path, body);
  };
  const run = (...argv: string[]) => main([...argv, '--instance', instance, '--only', 'web'], { api: () => api, secret: () => SECRET, out: () => {}, stamp: 'x' });
  await run('apply', 'one', '--publish');
  const sent = calls.length;
  await assert.rejects(run('apply', 'two', '--publish'), /adds domain second\.org/);
  await assert.rejects(run('apply', '--all', '--publish'), /TRACKSTACK_LICENSE/);
  assert.equal(calls.length, sent);
  await run('plan', 'two');
});

test('apply --publish with --only counts just the brands that have something to publish there', async () => {
  ownHome();
  const brand = (source_brand: string, domain: string, server?: string) => ({ ...plain, source_brand, domain, server, ...(server && { capi_token_entry: 'e' }) });
  const instance = instanceOf(brand('web-only', 'first.org', undefined), brand('one', 'second.org', 'GTM-SERVER'));
  const run = (name: string) => main(['apply', name, '--publish', '--only', 'server', '--instance', instance], { api: () => async () => ({}), secret: () => SECRET, out: () => {}, stamp: 'x' });
  await run('web-only');
  // second.org still fits: the skipped brand took no place.
  await assert.rejects(run('one'), /not visible/);
});

test('an id still to be made never goes into a container', async () => {
  for (const field of ['meta_pixel_id', 'ga4_measurement_id']) for (const command of ['plan', 'apply']) {
    const instance = instanceOf({ ...plain, [field]: 'new' });
    await assert.rejects(main([command, plain.source_brand, '--instance', instance], { api: () => async () => ({}), secret: () => SECRET, out: () => {}, stamp: 'x' }), /trackstack -- publish/);
  }
});
