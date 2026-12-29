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

## Pull requests

- Write the test first; every bug fix comes with a test that fails without it.
- Use invented data (`example.org`, `GTM-AAA111`) or recordings from your own test accounts with identifiers replaced.
- Never commit keys, tokens or a real instance directory.
- Commit messages follow `type(scope): what changes`.

By sending a contribution you agree that it is licensed under the [Elastic License 2.0](LICENSE).
