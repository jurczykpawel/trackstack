// The Worker and wrangler config of the gateway paths of one instance.
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { workerOf, type Instance } from '../../cookiestack-edge/scripts/instance.ts';

export function build({ instance, gateways }: Instance, out: string) {
  mkdirSync(out, { recursive: true });
  // The bundler resolves the import from the real place of the file.
  const source = relative(realpathSync(out), realpathSync(resolve(import.meta.dirname, '../src')));
  writeFileSync(join(out, 'worker.ts'), `import { createGateway } from '${source}/index';\nexport default createGateway(${JSON.stringify(gateways)});\n`);
  const wrangler = {
    name: 'gtm-gateway',
    main: 'worker.ts',
    compatibility_date: '2026-11-20',
    account_id: workerOf(instance).account_id,
    workers_dev: false,
    preview_urls: false,
    logpush: false,
    observability: { enabled: false },
    routes: gateways.flatMap(({ zone, path }) => [zone, `*.${zone}`].map((host) => ({ pattern: `${host}${path.slice(0, -1)}*`, zone_name: zone }))),
  };
  writeFileSync(join(out, 'wrangler.jsonc'), `${JSON.stringify(wrangler, null, 2)}\n`);
  return wrangler;
}
