// Global setup of the node and vitest tests: everything a run writes to the temporary directory goes to one directory, removed at the end.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let directory;
export function setup() {
  directory = mkdtempSync(join(tmpdir(), 'trackstack-tests-'));
  process.env.TMPDIR = directory; // the test processes start later and inherit it
}
export function teardown() {
  rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
}
export { setup as globalSetup, teardown as globalTeardown };
