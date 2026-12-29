import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
await build({ entryPoints: ['packages/site-consent/src/script.ts'], bundle: true, format: 'iife', minify: true, target: 'es2022', loader: { '.css': 'text' }, logOverride: { 'ignored-bare-import': 'silent' }, outfile: 'dist/site-consent/visitor-prefs.js' });
const script = await readFile('dist/site-consent/visitor-prefs.js');
console.log(`Site script: ${script.length} bytes; gzip ${gzipSync(script).length} bytes.`);
