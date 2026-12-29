# cookiestack-edge

Cloudflare Worker that serves the consent module (`site-consent`) from the site's own domain: `https://<host>/_c/consent.js`. Code is here; an instance is a directory of data. Behaviour, instance format and rollback: `README.md`.

## Commands

| Goal | Command |
|---|---|
| tests | `npm test` |
| types | `npm run typecheck` |
| new module version (after `npm run build` in the repo root) | `npm run add-version` (optionally `-- <file> <version>`) |
| instance | `npm run check\|build\|deploy\|status -- --instance <dir>` |
| site repository: copy and CSP | `npm run sync -- --instance <dir> --host <host> --to <repo>`; check: `npm run status -- --instance <dir> --host <host> --copies <repo>` |

## Rules

- Deploy only with the instance owner's approval; keep `CLOUDFLARE_API_TOKEN` in the environment only.
- Deploy with `npm run deploy`, never `wrangler deploy` alone: it resets the routes to fail closed.
- `server/` runs the same handler on a plain server; it writes out nothing about a request either.
- No brand names or hosts in the code (tested): all data lives in the instance, so every user runs the same code.
- A version in `versions/` is immutable: `add-version` refuses to overwrite it with other content. `src/versions.ts` is generated.
- Never log requests (visitor data): no `console.*` in the Worker, observability and logpush off.
- TDD: write the test before the change.
