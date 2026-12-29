// build | dev | deploy for one instance: npm run <command> -- --instance <directory>
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { failOpen } from '../../cookiestack-edge/scripts/fail-open.mjs';
import { admit } from '../../licensing/limit.ts';
import { loadInstance, workerOf } from '../../cookiestack-edge/scripts/instance.ts';
import { build } from './build.ts';

async function main() {
  const { positionals: [command], values } = parseArgs({ allowPositionals: true, options: { instance: { type: 'string' } } });
  if (!['build', 'dev', 'deploy'].includes(command ?? '') || !values.instance) throw new Error('Usage: npm run build|dev|deploy -- --instance <directory>');
  const loaded = loadInstance(resolve(process.env.INIT_CWD ?? '.', values.instance));
  workerOf(loaded.instance);
  if (!loaded.gateways.length) throw new Error('no site of this instance has gtmPath');
  // Asked first: routes deployed without the second step would stay fail closed.
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (command === 'deploy' && !token) throw new Error('CLOUDFLARE_API_TOKEN is not set');
  if (command === 'deploy') {
    const hosts = loaded.entries.filter(({ settings }) => (settings as { gtmPath?: string } | undefined)?.gtmPath).map(({ host }) => host);
    await admit(loaded.dir, { groups: [], hosts }, { write: true });
  }
  const out = join(loaded.dir, 'dist/gtm-gateway');
  const config = build(loaded, out);
  if (command === 'build') return console.log(`built ${config.routes.length} routes into ${out}`);
  const wrangler = spawnSync('npx', ['wrangler', command!, '--config', join(out, 'wrangler.jsonc')], { cwd: resolve(import.meta.dirname, '..'), stdio: 'inherit' });
  if (wrangler.status !== 0) throw new Error(`wrangler ${command} failed`);
  if (command === 'deploy') await failOpen(config, token!);
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
