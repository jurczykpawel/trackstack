// Stops a change of the product that leaves the documentation behind: `node scripts/docs-gate.ts <base>` compares <base>...HEAD.
import { execFileSync } from 'node:child_process';

// What a client runs or gets; tests, build tools and library versions are not part of it.
const PRODUCT = /^([\w-]+\.ts|(gtm|licensing)\/.+|packages\/[^/]+\/src\/.+|(cookiestack-edge|gtm-gateway)\/(src|server|scripts)\/.+)$/;
const NOT_PRODUCT = /(^|\/)(tsconfig\.json|playwright\.config\.ts|globals\.d\.ts)$/;
// CHANGELOG.md says what changed, a page says how it works now, so the changelog alone is not enough.
const PAGE = /^(README\.md|SECURITY\.md|docs\/.+\.md|skills\/.+\.md|(packages\/)?[\w-]+\/README\.md)$/;

/** What is missing, or undefined when the change may go in. */
export function docsProblem(files: string[], message: string): string | undefined {
  const product = files.filter((file) => PRODUCT.test(file) && !NOT_PRODUCT.test(file));
  if (!product.length || files.some((file) => PAGE.test(file)) || /^Docs: none — \S.+/m.test(message)) return;
  return `The product changed, but no documentation page did:\n${product.map((file) => `  ${file}`).join('\n')}\nUpdate the page that describes it, or end a commit message with a reason: "Docs: none — <reason>".`;
}

if (import.meta.main) {
  const base = process.argv[2]!;
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' });
  const problem = docsProblem(git('diff', '--name-only', `${base}...HEAD`).trim().split('\n'), git('log', '--format=%B', `${base}..HEAD`));
  if (problem) {
    console.error(problem);
    process.exitCode = 1;
  }
}
