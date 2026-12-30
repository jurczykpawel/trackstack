# TrackStack

> A consent banner and the measurement that starts only after consent, published together to your own accounts.

[![CI](https://github.com/jurczykpawel/trackstack/actions/workflows/ci.yml/badge.svg)](https://github.com/jurczykpawel/trackstack/actions/workflows/ci.yml)
[![Secret scan](https://github.com/jurczykpawel/trackstack/actions/workflows/secret-scan.yml/badge.svg)](https://github.com/jurczykpawel/trackstack/actions/workflows/secret-scan.yml)
![License](https://img.shields.io/badge/License-Elastic--2.0-blue)
![Status](https://img.shields.io/badge/Status-early-orange)

For freelancers, small businesses and agencies that want analytics and ad measurement to start only after consent, without renting a consent platform.

[Quick start](#quick-start) · [Full guide](docs/client-setup.md) · [For AI agents](#for-ai-agents) · [License](#license) · [Changelog](CHANGELOG.md)

![The consent banner on an example page: Accept all and Reject all have the same weight](docs/banner.png)

## Why

- **Nothing loads before consent:** GTM, GA4 and Meta start only after the visitor agrees; refusal is one click.
- **Your domain, your data:** the banner is served from the site's own domain; an optional [consent log](cookiestack-edge/README.md#consent-log) (early) stores consents and their withdrawals in your own Cloudflare account or on your own server.
- **One change, every site:** brand settings are JSON files; one command (`trackstack publish`) updates the hosts and the Tag Manager containers.

## How it works

1. You describe your sites in two JSON files: hosts, banner texts, Tag Manager, Analytics and Meta ids.
2. `trackstack plan` shows what would change in Tag Manager; `trackstack publish` puts the banner on your domain and the tags in your containers.
3. A visitor sees the banner. Before a choice and after a refusal, Google and Meta get no request; after consent, only the tools of the chosen categories run.

## What you need

- Node.js 26+.
- A Meta pixel, and accounts in Tag Manager and Analytics. Containers and the GA4 data stream you already have are named by their ids; for those you do not have write `"new"` and `publish` makes them ([docs/client-setup.md](docs/client-setup.md#let-publish-make-the-containers-and-the-ga4-property)).
- A Google service account key (JSON): switch on the Tag Manager API for its project and add its e-mail to the containers as a user with Publish.
- A Cloudflare API token and your domain in that account, with proxied DNS records. Or your own server with Docker or Node.js, or any web server for plain files.
- With a server-side GTM container: a Meta Conversions API token.

## Quick start

```sh
git clone https://github.com/jurczykpawel/trackstack.git && cd trackstack
npm ci && (cd cookiestack-edge && npm ci)
cp -R examples/client ../my-client      # your own server: examples/server
```

The copy is your instance, a directory of data only. In `../my-client`, replace the invented hosts, ids and texts with yours: every field is in [docs/client-setup.md](docs/client-setup.md). Without Umami, remove `umamiSrc` and `umami`. `gtmPath` serves GTM from your domain through a second Worker; remove it if you do not want that. Then:

```sh
npm run trackstack -- check --instance ../my-client     # files only, no keys
export GTM_SA_KEY="$(cat /path/to/key.json)"
export CLOUDFLARE_API_TOKEN=…                           # Workers Scripts: Edit, Workers Routes: Edit, Zone: Read
export TRACKSTACK_SECRET_META_CAPI_TOKEN___EXAMPLE=…    # named after `capi_token_entry`; without it the entry is read with `bw`
npm run trackstack -- publish --instance ../my-client
```

Add the banner high in `<head>` on every page, and remove the old trackers and cookie banner:

```html
<script src="/_c/consent.js"></script>
```

`publish` first checks files, keys, the Cloudflare account, routes, every container and the [license](#license), and lists what is missing before it writes anything. Then it publishes the banner and the containers, adds missing routes, waits for the hosts and says what is left to do by hand, including a measurement server that does not answer and a Google tag in a web container that TrackStack did not make. With `consentLog` on Cloudflare (D1: Edit on the token) it also makes the database.

- **Your own server:** set `"hosting": { "type": "server" }`; `publish` writes `dist/server/`, which you start with `docker compose up -d` behind your web server. Banner, cookie removal and consent log work as with Cloudflare: [path C](docs/client-setup.md#4a-path-c-your-own-server-with-docker).
- **Plain files:** set `"hosting": { "type": "files" }` in `instance.json` and remove `gtmPath` and `consentLog`. No Cloudflare token is needed; `publish` publishes the containers and builds `../my-client/dist/hosts/<host>/_c/consent.js`. Upload each file to its host and run `publish` again to confirm. To see the banner first, without any keys, build only these files: [step 4 of the guide](docs/client-setup.md#4-path-b-without-cloudflare).
- **Look before you publish:** `npm run trackstack -- plan --instance ../my-client` shows what each container would change (exit 2 = differences).
- **After publishing:** `npm run trackstack -- status --instance ../my-client` compares hosts and containers with the last publication and asks each measurement server for `/healthy`. `publish --resume` finishes a failed one; `--same-meaning` accepts changed consent texts.

Both examples fit the free version: one consent group and one domain.

## For AI agents

[skills/trackstack/SKILL.md](skills/trackstack/SKILL.md) tells an agent (Claude Code, Codex, Cursor) how to change an instance, check it and show you the differences before anything is published; [schema/instance.schema.json](schema/instance.schema.json) and [schema/brand.schema.json](schema/brand.schema.json) describe every field of the two files. To connect it, copy or symlink the `skills/trackstack` directory into the skills folder of your tool (e.g. `~/.claude/skills/`).

In a timed trial of version 1.1.1 (December 2026), an agent that had not seen the project before set up one site on its own server from these instructions in about 10 minutes: banner, Tag Manager containers, GA4 property, measurement server and consent log. The accounts, keys and DNS records were ready beforehand. An earlier run took 21 minutes, about 10 of them spent on the HTTPS certificate of the measurement server.

## What is in the box

| Part | Folder | What it does |
|---|---|---|
| Consent module (CookieStack) | `packages/site-consent/` | banner (Vanilla CookieConsent), Consent Mode v2, CSP helpers; for Astro or a single script |
| Banner delivery | `cookiestack-edge/` | serves each host its own `/_c/consent.js` from a Cloudflare Worker or your own server; also builds plain files for any web server |
| Google tag gateway | `gtm-gateway/` | Worker that serves GTM from your domain |
| Tag Manager templates | `gtm/` | `plan` / `apply` for web and server containers |

## Architecture of the standard

Three layers, one source each in this repository:

1. **Site:** shared consent banner (`packages/site-consent/`, copied into a site with `npm run vendor -- <site>`; the site keeps only its brand configuration). Cookieless Umami runs immediately; GTM, Google and Meta load only after consent.
2. **GTM web container per brand:** generated from templates in `gtm/` with `npm run gtm -- plan|apply`. GA4 sends to the brand's `t.<domain>`; the Meta pixel fires when marketing consent is granted.
3. **Server-side GTM:** one server container, shared by your own brands or one per client, reached through `t.<domain>` (any hosting with HTTPS). Routes events by GA4 stream to GA4, Meta Conversions API and Umami.

A fix is made once and rolled out to every brand by the same command.

## GTM templates

The web and server containers are described as data in `gtm/`; the fields of `tracking` and the `npm run gtm` commands are in [docs/gtm-templates.md](docs/gtm-templates.md).

## Publishing from code

Panels, scripts and agents can call the same publication from TypeScript: [docs/publishing-from-code.md](docs/publishing-from-code.md).

## Umami retention

Umami keeps visit statistics forever. `scripts/umami-retention.sh <months>` (12 or more) deletes older rows from its PostgreSQL database in one transaction; the connection comes from the usual `PG*` variables.

## Current boundaries

- Vanilla CookieConsent 3.3.1 powers the UI. English and Polish text are included, and you can bring your own. Optional tools are declared by name (`ga4`, `meta-pixel`, `tiktok-pixel`) and run as tags of your GTM container; independent tracker snippets already on a page must be removed or moved there. Automatic discovery and iframe blocking are not implemented.
- Consent cookies default to host-only. `cookie.domain` shares a choice with every subdomain of that domain; choices are not synchronized across unrelated hosts.
- The consent log is early and optional; it records a received consent or withdrawal, not an authenticated person's identity, and a single one can be missing after an outage: see [Consent log](cookiestack-edge/README.md#consent-log).
- This is an early version, not a finished production service.

## Checks

```sh
npm ci && (cd cookiestack-edge && npm ci) && (cd gtm-gateway && npm ci)
npm test && npm run typecheck && npm run build
(cd cookiestack-edge && npm test && npm run typecheck)
(cd gtm-gateway && npm test && npm run typecheck)
npx playwright install chromium && npm run test:browser
```

The browser suite checks the banner, the consent log and cookie removal in a real browser against local stand-ins (it needs `openssl`; on macOS it uses the installed Google Chrome).

Journey coverage is defined once in `test/journeys.json` and linked to browser test titles with `@Jnn`.

## Contributing

Bug reports and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems as described in [SECURITY.md](SECURITY.md). Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## License

[Elastic License 2.0](LICENSE): you may use, change and self-host it, also for your clients' sites; you may not offer it to third parties as a hosted or managed service.

**Free:** one consent group and one registrable domain with its subdomains, per person or company that publishes, counted over all their clients. **More needs a license:** it names a number of domains and does not limit groups.

The limit of one consent group and one domain per person or company is the rule stated in this README, while the text of the Elastic License 2.0 protects the license key mechanism (you may not change, disable or circumvent it).

Licenses are not on sale yet: if you need one, [open an issue](https://github.com/jurczykpawel/trackstack/issues). You set the key in `TRACKSTACK_LICENSE`.

What is already published keeps working and can be updated. The banner never asks for a license. Which commands check it and what is recorded: [docs/license.md](docs/license.md).

The browser runtime includes Vanilla CookieConsent by Orest Bida under MIT; bundled third-party files are listed in [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).
