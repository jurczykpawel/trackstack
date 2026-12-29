// check | build | deploy | status | sync for one instance: npm run <command> -- --instance <directory>
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { admit, contentOf, filesOf } from '../../licensing/limit.ts';
import { CONSENT_PATH } from '../src/compose.ts';
import { failOpen } from './fail-open.mjs';
import { build, deploy, hostingOf, loadInstance, moduleFile, serverSteps, workerOf } from './instance.ts';
import { reportStatus } from './status.mjs';
import { outdated, sync } from './sync.ts';

const { positionals: [command], values } = parseArgs({ allowPositionals: true, options: {
  instance: { type: 'string' },
  host: { type: 'string' },
  to: { type: 'string' },
  copies: { type: 'string' },
  copy: { type: 'string' },
  'content-only': { type: 'boolean', default: false },
  'same-meaning': { type: 'boolean', default: false },
} });
// npm runs scripts in the package directory; a path is meant from where the command was typed.
const from = (path: string) => resolve(process.env.INIT_CWD ?? '.', path);

async function main() {
  if (!['check', 'build', 'deploy', 'status', 'sync'].includes(command ?? '') || !values.instance) {
    throw new Error('Usage: npm run check|build|deploy|status -- --instance <directory> [check|build|deploy: --same-meaning] [deploy: --content-only]');
  }
  if (command === 'sync' && !(values.host && values.to)) throw new Error('Usage: npm run sync -- --instance <directory> --host <host> --to <site repository> [--copy <path in it>]');
  if (values.copies && !values.host) throw new Error('Usage: npm run status -- --instance <directory> --host <host> --copies <site repository or copy> [--copy <path in it>]');
  // `status` compares what is live, so a change not yet allowed out does not stop it.
  const loaded = loadInstance(from(values.instance), { compare: command !== 'status', sameMeaning: values['same-meaning'] });
  const out = join(loaded.dir, 'dist');
  const { type } = hostingOf(loaded.instance);
  // Plain files have nothing to deploy or ask; `status --copies` reads files only.
  if (type !== 'server' && (command === 'deploy' || (command === 'status' && !values.copies))) workerOf(loaded.instance);

  const admitted = () => admit(loaded.dir, contentOf(filesOf(loaded.dir)), { write: true });
  // Without a Worker the files of `build` or `sync` are what gets uploaded, so those are the publication.
  if ((command === 'build' || command === 'sync') && type === 'files') await admitted();

  if (command === 'check') for (const warning of loaded.warnings) console.warn(`warning: ${warning}`);
  if (command === 'check') console.log(`ok: ${loaded.entries.length} hosts`);
  if (command === 'build') {
    build(loaded);
    console.log(`built ${loaded.entries.length} hosts into ${out}`);
  }
  if (command === 'sync') for (const path of sync(loaded, values.host!, from(values.to!), values.copy)) console.log(`written ${path}`);
  if (command === 'status' && values.copies) {
    const stale = outdated(loaded, values.host!, from(values.copies), values.copy);
    console.log(stale.length ? stale.map((path) => `OUTDATED ${path}`).join('\n') : 'current');
    process.exitCode = stale.length ? 1 : 0;
  } else if (command === 'status') {
    const { lines, ok } = await reportStatus(loaded.entries, CONSENT_PATH, async (version: string) => moduleFile(version));
    console.log(lines.join('\n'));
    process.exitCode = ok ? 0 : 1;
  }
  if (command === 'deploy') {
    // Asked first: routes deployed without the second step would stay fail closed.
    const contentOnly = values['content-only'];
    const token = process.env.CLOUDFLARE_API_TOKEN;
    if (type !== 'server' && !token) throw new Error('CLOUDFLARE_API_TOKEN is not set');
    await admitted();
    await deploy(loaded, async (config) => {
      const deployed = spawnSync('npx', ['wrangler', 'deploy', '--config', join(out, 'wrangler.jsonc')], { cwd: resolve(import.meta.dirname, '..'), stdio: 'inherit' });
      if (deployed.status !== 0) throw new Error('wrangler deploy failed');
      if (!contentOnly) await failOpen(config, token!);
    }, { contentOnly });
    if (type === 'server') console.log(serverSteps(loaded.dir).join('\n'));
  }
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
