# gtm-gateway

Cloudflare Worker for Google tag gateway paths. Behaviour, limits and rollback: `README.md`.

## Commands

| Goal | Command |
|---|---|
| tests | `npm test` |
| types | `npm run typecheck` |
| build into the instance's `dist/` | `npm run build -- --instance <dir>` |
| run locally (real Google responses) | `npm run dev -- --instance <dir>` |
| deploy (and switch to fail open) | `npm run deploy -- --instance <dir>` |

## Rules

- Deploy only with the instance owner's approval; keep `CLOUDFLARE_API_TOKEN` in the environment only.
- Deploy with `npm run deploy`, never `wrangler deploy` alone: it resets the routes to fail closed.
- Paths, origins and routes come from the instance (`sites[].gtmPath` and `gtmId`). To change a path, edit the brand file, not the code.
- Never log requests (visitor data): no `console.log`, observability and logpush off.
- TDD: write the test before the change.
