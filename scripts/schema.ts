// Writes schema/*.schema.json, the description of the instance files for editors and AI agents: npm run schema
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { brandFile, instanceFile } from '../cookiestack-edge/scripts/instance.ts';
import { Brand } from '../gtm/lib.ts';

/** `check` reads `tracking` apart from the rest of a brand file; the schema shows both together. */
const brand = brandFile.extend({ tracking: z.array(Brand).optional().describe(brandFile.shape.tracking.description!) });
/** `input`: what a person writes, so a field with a default is not required. */
const text = (schema: z.ZodType) => `${JSON.stringify(z.toJSONSchema(schema, { io: 'input' }), null, 2)}\n`;

export const schemas = () => ({ instance: text(instanceFile), brand: text(brand) });

if (import.meta.main) {
  const out = resolve(import.meta.dirname, '../schema');
  mkdirSync(out, { recursive: true });
  for (const [name, content] of Object.entries(schemas())) writeFileSync(join(out, `${name}.schema.json`), content);
}
