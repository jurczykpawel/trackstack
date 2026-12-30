# TrackStack

CookieStack is the consent module of TrackStack. Use Node.js 26+ and TypeScript; the consent log is a Cloudflare D1 database, or SQLite on your own server. The browser runtime uses Vanilla CookieConsent with custom CSS.

## Rules

- Never run optional services without valid consent.
- Free publication allows one consent group and one registrable domain, including explicitly allowed subdomains. No automatic consent transfer across unrelated hosts.
- Test first. Tests use temporary databases and the invented instance in `test/fixtures/client/`; no test touches a real Google or Cloudflare account.
- Update the page that describes a behaviour in the same pull request; CI checks it. Before a release follow "Release" in `CONTRIBUTING.md`, including the full reading of the documentation.
- No production changes or deploys without the approval of the instance owner.

## Commands

`npm run trackstack -- check|plan|publish|status --instance <directory>` is the main way (`cli.ts`, `cloudflare.ts`); `publish` changes real accounts and needs the owner's approval.

After changing a field of the instance files run `npm run schema` (`schema/`); the guide for a client's agent is `skills/trackstack/SKILL.md`, and its examples are tested.

`npm test`, `npm run typecheck`, `npm run build`, `npm run test:browser`; the two Workers have their own `package.json` and `AGENTS.md` (`cookiestack-edge/`, `gtm-gateway/`).

`npm run gtm -- plan <source_brand|--all> --instance <directory>` reads Tag Manager containers; `apply` changes them and needs the owner's approval. Deploy the Workers only with `npm run deploy -- --instance <directory>` (fail open).
