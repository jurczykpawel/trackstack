import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

// Wrangler bundles versions/*.txt as text modules; tests need the same.
export default defineConfig({
  test: { globalSetup: '../test/temp-dir.mjs' },
  plugins: [
    {
      name: 'txt-as-text',
      transform(_code, id) {
        if (id.endsWith('.txt')) return `export default ${JSON.stringify(readFileSync(id, 'utf8'))};`;
      },
    },
  ],
});
