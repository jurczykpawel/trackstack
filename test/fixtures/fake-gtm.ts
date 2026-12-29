// Tag Manager as it behaves, for tests: a new workspace starts from the latest version, creating a version consumes the workspace.
import assert from 'node:assert/strict';
import type { Api } from '../../gtm/lib.js';

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const KINDS: Record<string, string> = { built_in_variables: 'builtInVariable', templates: 'customTemplate', variables: 'variable', triggers: 'trigger', clients: 'client', tags: 'tag' };
const LIST: Record<string, string> = { customTemplate: 'template' };

export type Container = { live: any; latest: any; workspaces: Map<string, any>; versions: any[] };
export const emptyContainers = (): Record<string, Container> => Object.fromEntries(['GTM-AAA111', 'GTM-BBB222', 'GTM-CCC333'].map((id) => [id, { live: {}, latest: {}, workspaces: new Map(), versions: [] }]));
type Request = <T>(what: string, body: unknown, run: () => T) => Promise<T>;

export function fakeGtm(containers: Record<string, Container>, request: Request): Api {
  let n = 100 + Math.max(0, ...JSON.stringify(Object.values(containers).map((c) => [c.latest, [...c.workspaces.values()]])).match(/(?<=\/)\d+(?=")/g)?.map(Number) ?? []);
  return (method, path, body: any) => request(`${method} ${path}`, body, () => {
    if (path === 'accounts') return { account: [{ path: 'accounts/1' }] };
    if (path === 'accounts/1/containers') return { container: Object.keys(containers).map((publicId) => ({ publicId, path: `c/${publicId}`, name: publicId })) };
    const c = containers[path.split('/')[1]!]!;
    const rest = path.split('/').slice(2).join('/');
    if (rest === 'versions:live') return clone(c.live);
    if (rest === 'workspaces') {
      if (method === 'GET') return { workspace: [...c.workspaces.values()].map(({ name, path }) => ({ name, path })) };
      const ws = { name: body.name, path: `${path}/${++n}`, state: clone(c.latest) };
      // Entities are addressed inside the workspace that holds them.
      for (const e of Object.values(ws.state).flat() as any[]) e.path = `${ws.path}/${e.path.split('/').slice(-2).join('/')}`;
      c.workspaces.set(ws.name, ws);
      return { name: ws.name, path: ws.path };
    }
    if (rest.startsWith('versions/')) { c.live = clone(c.versions[Number(rest.split('/')[1]!.split(':')[0])]); return {}; }
    const found = [...c.workspaces.values()].find((ws) => path.startsWith(`${ws.path}:`) || path.startsWith(`${ws.path}/`));
    assert.ok(found, `no workspace for ${method} ${path}`);
    if (path.endsWith(':create_version')) {
      c.latest = clone(found.state);
      c.workspaces.delete(found.name);
      return { containerVersion: { path: `c/${path.split('/')[1]}/versions/${c.versions.push(clone(c.latest)) - 1}` } };
    }
    const [endpoint, query] = path.slice(found.path.length + 1).split('?');
    const [collection, id] = endpoint!.split('/');
    const kind = KINDS[collection!]!;
    const items: any[] = (found.state[kind] ??= []);
    if (method === 'GET') return { [LIST[kind] ?? kind]: clone(items) };
    if (method === 'PUT') { items.splice(items.findIndex((e) => e.path.endsWith(`/${collection}/${id}`)), 1, clone(body)); return body; }
    if (method === 'DELETE') { items.splice(items.findIndex((e) => e.path.endsWith(`/${collection}/${id}`)), 1); return {}; }
    const item = { ...(body ?? { type: query!.split('=')[1] }), path: `${found.path}/${collection}/${++n}`, [`${LIST[kind] ?? kind}Id`]: String(n), containerId: 'c' };
    items.push(item);
    return clone(item);
  });
}
