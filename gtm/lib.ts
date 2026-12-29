import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

export type Entity = Record<string, any>;
export const KINDS = ['builtInVariable', 'customTemplate', 'variable', 'trigger', 'client', 'tag'] as const;
export type Kind = (typeof KINDS)[number];
export type State = Partial<Record<Kind, Entity[]>>;
export type Api = (method: string, path: string, body?: unknown) => Promise<any>;
export type Op = { kind: Kind; name: string; action: 'create' | 'update' | 'retire'; want: Entity; keys?: string[]; raw?: Entity };

const ENDPOINT: Record<Kind, string> = { builtInVariable: 'built_in_variables', customTemplate: 'templates', variable: 'variables', trigger: 'triggers', client: 'clients', tag: 'tags' };
const LIST_KEY: Record<Kind, string> = { ...ENDPOINT, builtInVariable: 'builtInVariable', customTemplate: 'template', variable: 'variable', trigger: 'trigger', client: 'client', tag: 'tag' };
const STAGES: Kind[][] = [['builtInVariable', 'customTemplate'], ['variable', 'trigger', 'client'], ['tag']];
const BUILTIN_TRIGGERS: Record<string, string> = { 'All Pages': '2147479553', 'Initialization - All Pages': '2147479573' };
const STANDARD = ['AddPaymentInfo', 'AddToCart', 'AddToWishlist', 'CompleteRegistration', 'Contact', 'CustomizeProduct', 'Donate', 'FindLocation', 'InitiateCheckout', 'Lead', 'PageView', 'Purchase', 'Schedule', 'Search', 'StartTrial', 'SubmitApplication', 'Subscribe', 'ViewContent'];
const ROOT = new URL('./', import.meta.url);

export const Brand = z.strictObject({
  source_brand: z.string().regex(/^[a-z0-9-]+$/).describe('Short name of this entry, unique in the instance.'),
  label: z.string().min(1).describe('Name of the brand as it appears in the names of tags and triggers.'),
  domain: z.string().min(1).describe('Domain of the site, without https://.'),
  sgtm_url: z.url().optional().describe('Address of the server-side container; without it https://t.<domain>.'),
  web: z.string().regex(/^(GTM-[A-Z0-9]+|new)$/).describe('Web container id from Tag Manager, or "new" to have `trackstack publish` make the container and write its id here.'),
  server: z.string().regex(/^(GTM-[A-Z0-9]+|new)$/).optional().describe('Server container id from Tag Manager, when there is one, or "new" to have `trackstack publish` make it.'),
  ga4_measurement_id: z.string().regex(/^(G-[A-Z0-9]+|new)$/).describe('GA4: Admin > Data streams > the web stream (G-…), or "new" to have `trackstack publish` make the property and the stream.'),
  meta_pixel_id: z.string().regex(/^(\d+|new)$/).describe('Pixel (dataset) id from Meta Events Manager, or "new" to have `trackstack publish` make the pixel and write its id here; "new" needs capi_token_entry.'),
  capi_token_entry: z.string().min(1).optional().describe('Name of the password manager entry holding the Meta Conversions API token, never the token; required with server.'),
  // Exact names of entities removed after the template ones exist. Nothing is removed unless it is listed here.
  retire: z.strictObject({
    tag: z.array(z.string()).default([]).describe('Exact names of tags to remove from the web container.'),
    trigger: z.array(z.string()).default([]).describe('Exact names of triggers to remove from the web container.'),
  }).default({ tag: [], trigger: [] }).describe('Old entities that the new tags replace.'),
  // One Meta Pixel tag per entry, fired by the dataLayer event `event`; `name` tells apart two entries with the same Meta event.
  // `when` adds a second trigger condition `{{DLV - key}} equals value`, for sites that send one dataLayer event with the real name in a field.
  // `params` become Meta event properties; `{{DLV - a.b}}` reads dataLayer key `a.b` (that variable is created once).
  conversions: z.array(z.strictObject({
    event: z.string().min(1).describe('dataLayer event the site pushes when it happens.'),
    meta: z.string().regex(/^[A-Za-z]+$/).describe('Meta event name, e.g. Lead or Purchase; another name becomes a custom event.'),
    name: z.string().min(1).optional().describe('Name of the tag; needed to tell apart two entries with the same meta.'),
    when: z.strictObject({
      key: z.string().min(1).describe('dataLayer key.'),
      value: z.string().min(1).describe('Value the key must have.'),
    }).optional().describe('Second condition, for sites that push one event with the real name in a field.'),
    params: z.record(z.string(), z.string()).default({}).describe('Meta event properties; {{DLV - a.b}} reads dataLayer key a.b.'),
    twin: z.union([z.literal(false), z.array(z.string())]).default([]).describe('Server copy of the event: false for none, or the names from params it carries.'),
    ga4: z.string().regex(/^[a-z][a-z0-9_]*$/).optional().describe('GA4 event name; without it Google Analytics does not get this conversion.'),
    ga4_params: z.record(z.string(), z.string()).default({}).describe('Parameters of the GA4 event, e.g. value, currency, transaction_id.'),
  })).default([]).describe('What counts as a conversion: one Meta Pixel tag per entry.'),
  // Brand CAPI tag only: accept events from pages under `origin`, send that origin as the source URL and no referrer;
  // `block` = existing triggers that also stop the tag, `params` = tag settings replacing the shared ones.
  capi: z.strictObject({
    origin: z.url().describe('Only events from pages under this address are accepted and it is sent as the source.'),
    block: z.array(z.string()).default([]).describe('Existing server container triggers that also stop the tag.'),
    params: z.record(z.string(), z.union([z.string(), z.boolean()])).default({}).describe('Tag settings that replace the shared ones.'),
  }).optional().describe('Limits of the Conversions API tag of this brand.'),
  // Visitors whose dataLayer `key` equals `value` do not get the Google Tag.
  ga4_exclude: z.strictObject({
    key: z.string().min(1).describe('dataLayer key.'),
    value: z.string().min(1).describe('Value that marks the visitor.'),
  }).optional().describe('Visitors with this dataLayer value do not get the Google Tag.'),
  // dataLayer event pushed on every client-side navigation (document not reloaded): fires one more PageView, with a new event ID, under the conversion consent.
  spa_page_event: z.string().min(1).optional().describe('dataLayer event the site pushes on client-side navigation; adds a PageView.'),
  // Names of existing triggers that stop the PageView and every conversion tag.
  block: z.array(z.string()).default([]).describe('Names of existing triggers that stop the PageView and every conversion.'),
});
export type Brand = z.infer<typeof Brand>;

/** The `tracking` entries of the brand files of an instance, by source_brand. */
export function trackingOf(files: { file: string; tracking?: unknown[] }[]) {
  const found = new Map<string, Brand>();
  const problems: string[] = [];
  for (const { file, tracking = [] } of files) tracking.forEach((entry, i) => {
    const parsed = Brand.safeParse(entry);
    if (!parsed.success) problems.push(`${file}: tracking[${i}]:\n${z.prettifyError(parsed.error)}`);
    else if (found.has(parsed.data.source_brand)) problems.push(`${file}: tracking[${i}]: source_brand "${parsed.data.source_brand}" is used twice`);
    else found.set(parsed.data.source_brand, parsed.data);
  });
  return { brands: new Map([...found].sort(([a], [b]) => (a < b ? -1 : 1))), problems };
}

/** The containers of a brand. */
export const jobsOf = ({ web, server }: Pick<Brand, 'web' | 'server'>): ['web' | 'server', string][] => [['web', web], ...(server ? [['server', server] as ['server', string]] : [])];

/** Containers the service account sees, by public id. */
export async function containersOf(api: Api) {
  const containers = new Map<string, { path: string; name: string }>();
  for (const a of (await api('GET', 'accounts')).account ?? [])
    for (const c of (await api('GET', `${a.path}/containers`)).container ?? []) containers.set(c.publicId, c);
  return containers;
}

export function loadTracking(instance: string) {
  const dir = join(instance, 'brands');
  const { brands, problems } = trackingOf(readdirSync(dir).filter((file) => file.endsWith('.json')).sort()
    .map((file) => ({ file, tracking: JSON.parse(readFileSync(join(dir, file), 'utf8')).tracking })));
  if (problems.length) throw new Error(problems.join('\n'));
  return brands;
}

/** Renders gtm/<kind>.json for one brand. Only the known ${...} keys are substituted, everything else stays verbatim. */
export function loadTemplate(kind: 'web' | 'server', brand: Brand, secrets: Record<string, string>): State {
  const vars: Record<string, string> = {
    label: brand.label, source_brand: brand.source_brand, domain: brand.domain, ga4: brand.ga4_measurement_id,
    pixel: brand.meta_pixel_id, sgtm_url: brand.sgtm_url ?? `https://t.${brand.domain}`, ...secrets,
  };
  const sub = (s: string) => s.replace(/\$\{(\w+)\}/g, (m, k) => vars[k] ?? m);
  const walk = (x: any): any => typeof x === 'string' ? sub(x) : Array.isArray(x) ? x.map(walk) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, walk(v)])) : x;
  const raw = JSON.parse(readFileSync(new URL(`${kind}.json`, ROOT), 'utf8'));
  if (kind === 'web') { addConversions(raw, brand); excludeVisitors(raw, brand); }
  else restrictCapi(raw, brand);
  return Object.fromEntries(KINDS.map((k) => [k, (raw[k] ?? []).map((e: Entity) => {
    const { templateFile, ...rest } = walk(e);
    return templateFile ? { ...rest, templateData: sub(readFileSync(new URL(`templates/${templateFile}`, ROOT), 'utf8')) } : rest;
  })]));
}

const tpl = (key: string, value: string) => ({ type: 'template', key, value });
const everyEvent = { type: 'matchRegex', parameter: [tpl('arg0', '{{_event}}'), tpl('arg1', '.*')] };

function excludeVisitors(raw: Record<string, any[]>, { ga4_exclude: ex }: Pick<Brand, 'ga4_exclude'>) {
  if (!ex) return;
  const variable = `DLV - ${ex.key}`, trigger = '${label} - GA4 excluded visitor';
  raw.variable.push({ name: variable, type: 'v', parameter: [{ type: 'integer', key: 'dataLayerVersion', value: '2' }, { type: 'boolean', key: 'setDefaultValue', value: 'false' }, tpl('name', ex.key)] });
  raw.trigger.push({ name: trigger, type: 'pageview', filter: [{ type: 'equals', parameter: [tpl('arg0', `{{${variable}}}`), tpl('arg1', ex.value)] }] });
  raw.tag.find((t) => t.name === 'Google Tag - GA4 (server-side)')!.blockingTriggerId = [trigger];
}

function restrictCapi(raw: Record<string, any[]>, { capi }: Pick<Brand, 'capi'>) {
  if (!capi) return;
  const outside = '${label} - CAPI outside origin', anonymous = '${label} - CAPI without event ID', location = 'EVD - ${label} page_location', empty = 'EVD - ${label} empty';
  const host = new URL(capi.origin).origin.replace(/\./g, '\\.');
  // `empty` reads a key no event has, so it is undefined and the field it fills is left out of the request.
  for (const [name, path] of [[location, 'page_location'], [empty, 'trackstack_empty']]) raw.variable.push({ name, type: 'cvt:Event Data', parameter: [tpl('keyPath', path)] });
  raw.trigger.push({ name: outside, type: 'customEvent', customEventFilter: [everyEvent], filter: [{ type: 'matchRegex', parameter: [tpl('arg0', `{{${location}}}`), tpl('arg1', `^${host}([/?#]|$)`), { type: 'boolean', key: 'negate', value: 'true' }] }] });
  // A missing value compares as the text "undefined"; this trigger blocks it even where a brand has its own trigger settings.
  raw.trigger.push({ name: anonymous, type: 'customEvent', customEventFilter: [everyEvent], filter: [{ type: 'matchRegex', parameter: [tpl('arg0', '{{EVD - meta_event_id}}'), tpl('arg1', '^(undefined|null)?$')] }] });
  const tag = raw.tag.find((t) => t.name === '${label} - Facebook Conversion API')!;
  tag.blockingTriggerId = [...capi.block, outside, anonymous];
  const set = new Map(Object.entries(capi.params).map(([k, v]) => [k, typeof v === 'boolean' ? { type: 'boolean', key: k, value: String(v) } : tpl(k, v)]));
  tag.parameter = [...tag.parameter.map((p: Entity) => set.get(p.key) ?? p), ...[...set.values()].filter((p) => !tag.parameter.some((q: Entity) => q.key === p.key))];
  const data = tag.parameter.find((p: Entity) => p.key === 'serverEventDataList');
  data.list = [...data.list, ...[['event_source_url', new URL(capi.origin).href], ['referrer_url', `{{${empty}}}`]].map(([n, v]) => ({ type: 'map', map: [tpl('name', n), tpl('value', v)] }))];
}

/** Adds, for each conversion, a trigger on its dataLayer event and a copy of the PageView tag (same consent) with that Meta event. */
function addConversions(raw: Record<string, any[]>, { conversions: own, spa_page_event, block, server }: Pick<Brand, 'conversions' | 'spa_page_event' | 'block' | 'server'>) {
  const conversions = spa_page_event ? [{ event: spa_page_event, meta: 'PageView', name: 'PageView (view transition)', params: {} }, ...own] : own;
  const found = raw.tag.find((t) => t.name === 'Meta Pixel - PageView (marketing consent)');
  if (found && block.length) found.blockingTriggerId = block;
  const param = (key: string, value: string) => ({ type: 'template', key, value });
  // A GA4 event for the server container, carrying the id of its Meta twin as `meta_event_id` (gtag drops a parameter named `event_id`).
  // It has the twin's trigger, block and consent; the CAPI tag in the server container reads `meta_event_id`.
  // The server URL is set on the event too: it fires on the consent update, before the Google Tag's own config applies, and would go to google-analytics.com.
  const url = '{{Const - Server Container URL}}';
  const toServer = (tag: any, name: string, meta: string, id: string, extra: string[][] = []) => server && raw.tag.push({
    ...tag, name: `GA4 Event - ${name} (marketing consent)`, type: 'gaawe',
    parameter: [{ type: 'boolean', key: 'sendEcommerceData', value: 'false' }, param('eventName', meta), param('measurementIdOverride', '{{Const - GA4 ID}}'),
      { type: 'list', key: 'eventSettingsTable', list: [['meta_event_id', id], ...extra, ['server_container_url', url], ['transport_url', url]].map(([k, v]) => ({ type: 'map', map: [param('parameter', k), param('parameterValue', v)] })) }],
  });
  if (found) toServer(found, 'PageView', 'PageView', '{{${label} - PageView ID}}');
  if (!conversions.length) return;
  const pageView = found!;
  raw.variable.push(
    { name: 'DLV - event_id', type: 'v', parameter: [{ type: 'integer', key: 'dataLayerVersion', value: '2' }, param('name', 'event_id')] },
    { name: '${label} - Event ID', type: 'cvt:${label} - stable event ID', parameter: [param('mode', 'event'), param('eventName', '{{_event}}'), param('uniqueEventId', '{{DLV - event_id}}'), param('sharedId', '{{DLV - event_id}}')] },
  );
  const dlv = (key: string) => raw.variable.some((v) => v.name === `DLV - ${key}`) || raw.variable.push({ name: `DLV - ${key}`, type: 'v', parameter: [{ type: 'integer', key: 'dataLayerVersion', value: '2' }, param('name', key)] });
  const analytics = raw.tag.find((t) => t.name === 'Google Tag - GA4 (server-side)')?.consentSettings;
  for (const { event, meta, name = meta, params = {}, when, twin = [], ga4, ga4_params = {} } of conversions as Brand['conversions']) {
    const trigger = when ? `\${label} - ${event} ${when.value}` : `\${label} - ${event}`;
    if (when) dlv(when.key);
    for (const v of [...Object.values(params), ...Object.values(ga4_params)]) for (const [, key] of v.matchAll(/\{\{DLV - ([^}]+)\}\}/g)) dlv(key);
    const props = Object.entries(params).map(([k, v]) => ({ type: 'map', map: [param('name', k), param('value', v)] }));
    raw.trigger.push({ name: trigger, type: 'customEvent', customEventFilter: [{ type: 'equals', parameter: [param('arg0', '{{_event}}'), param('arg1', event)] }], ...when && { filter: [{ type: 'equals', parameter: [param('arg0', `{{DLV - ${when.key}}}`), param('arg1', when.value)] }] } });
    const custom = !STANDARD.includes(meta);
    const set = (p: any) => p.key === 'standardEventName' ? { ...p, ...custom && { key: 'customEventName' }, value: meta } : custom && p.key === 'eventName' ? { ...p, value: 'custom' } : p.key === 'eventId' ? { ...p, value: '{{${label} - Event ID}}' } : p;
    const { tagFiringOption, ...rest } = pageView;
    const meta_tag = { ...rest, name: `Meta Pixel - ${name} (marketing consent)`, parameter: [...pageView.parameter.map(set), ...(props.length ? [{ type: 'list', key: 'objectPropertyList', list: props }] : [])], firingTriggerId: [trigger] };
    raw.tag.push(meta_tag);
    if (twin) toServer({ ...meta_tag, tagFiringOption: 'oncePerEvent' }, name, meta, '{{${label} - Event ID}}', twin.map((k) => [k, params[k] ?? fail(`${name}: twin parameter "${k}" is not in params`)]));
    // No meta_event_id here, so the server container forwards this one to Google Analytics and keeps it away from Meta.
    const ga4Settings = [...Object.entries(ga4_params), ...server ? [['server_container_url', url], ['transport_url', url]] : []];
    if (ga4) raw.tag.push({
      name: `GA4 Event - ${when?.value ?? event} → ${ga4}`, type: 'gaawe', firingTriggerId: [trigger], tagFiringOption: 'oncePerEvent', consentSettings: analytics, ...block?.length && { blockingTriggerId: block },
      parameter: [{ type: 'boolean', key: 'sendEcommerceData', value: 'false' }, param('eventName', ga4), param('measurementIdOverride', '{{Const - GA4 ID}}'),
        ...ga4Settings.length ? [{ type: 'list', key: 'eventSettingsTable', list: ga4Settings.map(([k, v]) => ({ type: 'map', map: [param('parameter', k), param('parameterValue', v)] })) }] : []],
    });
  }
}

const keyOf = (kind: Kind, e: Entity): string => (kind === 'builtInVariable' ? e.type : e.name);
const typeOf = (t: Entity) => (t.galleryReference?.galleryTemplateId ? `cvt_${t.galleryReference.galleryTemplateId}` : `cvt_${t.containerId}_${t.templateId}`);
// Sorts keyed parameter arrays so the order the API returns them in does not matter.
const canon = (x: any): any => Array.isArray(x)
  ? (x.every((e) => e && typeof e.key === 'string') ? [...x].sort((a, b) => a.key.localeCompare(b.key)) : x).map(canon)
  : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, canon(x[k])])) : x;
const same = (a: unknown, b: unknown) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

/** Live entity with trigger ids and custom template types replaced by names, so it compares with the template. */
function byName(kind: Kind, e: Entity, have: State): Entity {
  const triggers = new Map<string, string>([...Object.entries(BUILTIN_TRIGGERS).map(([n, i]): [string, string] => [i, n]), ...(have.trigger ?? []).map((t): [string, string] => [t.triggerId, t.name])]);
  const types = new Map((have.customTemplate ?? []).map((t): [string, string] => [typeOf(t), `cvt:${t.name}`]));
  const r = { ...e };
  if (kind === 'tag') for (const f of ['firingTriggerId', 'blockingTriggerId']) if (r[f]) r[f] = r[f].map((i: string) => triggers.get(i) ?? i);
  if (typeof r.type === 'string' && types.has(r.type)) r.type = types.get(r.type);
  return r;
}

export function diff(want: State, have: State): Op[] {
  const ops: Op[] = [];
  for (const kind of KINDS) {
    const live = (have[kind] ?? []).map((raw) => ({ raw, e: byName(kind, raw, have) }));
    for (const w of want[kind] ?? []) {
      const name = keyOf(kind, w);
      const found = live.find(({ e }) => keyOf(kind, e) === name);
      if (!found) { ops.push({ kind, name, action: 'create', want: w }); continue; }
      const keys = kind === 'builtInVariable' ? [] : Object.keys(w).filter((k) => !same(w[k], found.e[k]));
      if (keys.length) ops.push({ kind, name, action: 'update', want: w, keys, raw: found.raw });
    }
  }
  return ops;
}

/** The entity as the API wants it: trigger names and custom template names turned into ids. */
function toApi(op: Op, have: State): Entity {
  const r = { ...op.want };
  const id = (kind: 'trigger', name: string) => BUILTIN_TRIGGERS[name] ?? have[kind]?.find((t) => t.name === name)?.triggerId ?? fail(`${kind} "${name}" not found`);
  if (op.kind === 'tag') for (const f of ['firingTriggerId', 'blockingTriggerId']) if (r[f]) r[f] = r[f].map((n: string) => id('trigger', n));
  if (typeof r.type === 'string' && r.type.startsWith('cvt:')) {
    const t = have.customTemplate?.find((c) => `cvt:${c.name}` === r.type);
    r.type = t ? typeOf(t) : fail(`custom template "${r.type.slice(4)}" not found`);
  }
  return r;
}
const fail = (msg: string): never => { throw new Error(msg); };

export async function list(api: Api, path: string, key: string): Promise<Entity[]> {
  const out: Entity[] = [];
  for (let token = ''; ;) {
    const page = await api('GET', `${path}${token ? `${path.includes('?') ? '&' : '?'}pageToken=${encodeURIComponent(token)}` : ''}`);
    out.push(...(page[key] ?? []));
    if (!(token = page.nextPageToken)) return out;
  }
}

/** Live (published) version of a container; a container that was never published is empty. */
export async function readLive(api: Api, container: string): Promise<State> {
  try { return await api('GET', `${container}/versions:live`); } catch (e: any) { if (e.status === 404) return {}; throw e; }
}

/** Entities the brand asked to remove, found by exact name; a name that is not there is skipped. Tags go before triggers. */
export function retirements(retire: Brand['retire'] | undefined, have: State): Op[] {
  return (['tag', 'trigger'] as const).flatMap((kind) => (retire?.[kind] ?? []).flatMap((name) => {
    const raw = (have[kind] ?? []).find((e) => e.name === name);
    return raw ? [{ kind, name, action: 'retire' as const, want: {}, raw }] : [];
  }));
}

export const planContainer = async (api: Api, container: string, want: State, retire?: Brand['retire']) => {
  const live = await readLive(api, container);
  return [...diff(want, live), ...retirements(retire, live)];
};

async function readWorkspace(api: Api, ws: string, want: State): Promise<State> {
  const kinds = KINDS.filter((k) => want[k]?.length || k === 'trigger' || k === 'customTemplate' || k === 'tag');
  return Object.fromEntries(await Promise.all(kinds.map(async (k) => [k, await list(api, `${ws}/${ENDPOINT[k]}`, LIST_KEY[k])]))) as State;
}

export async function applyContainer(api: Api, container: string, want: State, opts: { publish: boolean; stamp: string }, retire?: Brand['retire']) {
  const ops = await planContainer(api, container, want, retire);
  if (!ops.length) return { ops, published: false };
  const name = `trackstack-apply-${opts.stamp}`;
  const ws = (await list(api, `${container}/workspaces`, 'workspace')).find((w) => w.name === name)
    ?? await api('POST', `${container}/workspaces`, { name, description: 'Created by npm run gtm' });
  if (ws.name !== name) fail('refusing to write outside the apply workspace');
  for (const stage of STAGES) {
    const have = await readWorkspace(api, ws.path, want);
    for (const op of diff(want, have).filter((o) => stage.includes(o.kind))) {
      const body = toApi(op, have);
      if (op.kind === 'builtInVariable') await api('POST', `${ws.path}/${ENDPOINT.builtInVariable}?type=${op.want.type}`);
      else if (op.action === 'create') await api('POST', `${ws.path}/${ENDPOINT[op.kind]}`, body);
      else await api('PUT', op.raw!.path, { ...op.raw, ...body });
    }
  }
  for (const op of retirements(retire, await readWorkspace(api, ws.path, want))) await api('DELETE', op.raw!.path);
  if (!opts.publish) return { ops, published: false, workspace: name };
  const version = await api('POST', `${ws.path}:create_version`, { name: `TrackStack apply ${opts.stamp}`, notes: 'Created by npm run gtm apply' });
  if (version.compilerError) fail(`GTM reports a compiler error in workspace ${name}; nothing was published`);
  await api('POST', `${version.containerVersion.path}:publish`);
  return { ops, published: true, workspace: name };
}

export const describe = (op: Op) => `${{ create: '+', update: '~', retire: '-' }[op.action]} ${op.kind} "${op.name}"${op.keys ? ` (${op.keys.join(', ')})` : ''}`;
