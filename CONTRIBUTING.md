# Contributing

## Setup

Node.js 26+.

```sh
npm ci
(cd cookiestack-edge && npm ci)
(cd gtm-gateway && npm ci)
```

## Checks

CI runs the same ones on every pull request.

```sh
npm test && npm run typecheck && npm run build
(cd cookiestack-edge && npm test && npm run typecheck)
(cd gtm-gateway && npm test && npm run typecheck)
npx playwright install chromium && npm run test:browser
```

## Release

1. Read the changes since the last tag (`git log <last tag>..main`) next to the pages they touch, and check every `Docs: none` reason.
2. Read `README.md`, `docs/`, `skills/trackstack/SKILL.md` and the READMEs of the packages from top to bottom and check every statement against the code: commands, fields, versions, limits, what is free, the screenshot. Follow the quick start in a fresh clone. Fix what is stale in a pull request before the tag.
3. Rename "Unreleased" in `CHANGELOG.md` to the new version and set the same `version` in `package.json`.
4. Tag the commit on `main` with green CI and publish the release with that changelog section.

## Pull requests

- Write the test first; every bug fix comes with a test that fails without it.
- Use invented data (`example.org`, `GTM-AAA111`) or recordings from your own test accounts with identifiers replaced.
- Never commit keys, tokens or a real instance directory.
- Change the page that describes a behaviour together with the code (`README.md`, `docs/`, `skills/`, the README of a package). CI refuses a product change without one; when no page is affected, end a commit message with the reason, for example `Docs: none — the output is the same`.
- Commit messages follow `type(scope): what changes`.

By sending a contribution you agree that it is licensed under the [Elastic License 2.0](LICENSE).
