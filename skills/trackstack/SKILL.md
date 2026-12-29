---
name: trackstack
description: Change and publish a TrackStack instance (instance.json and brands/*.json) - consent banner and measurement. Use when asked to add a site or host, count or stop counting a conversion (Meta, GA4), change the banner text, check or publish these settings, or when `trackstack publish` refuses.
---

# TrackStack

An instance is a directory of JSON files (often `trackstack/` in the client's repository): `instance.json` and `brands/<brand>.json`. You edit those files; the commands below turn them into the banner and the Tag Manager tags. Run them in the TrackStack repository (the directory with `cli.ts`, after `npm ci` there and in `cookiestack-edge/`); paths in this guide start there. `<dir>` is the instance directory. Talk to the client in their language.

## Order of work

1. **Read** `instance.json`, every `brands/*.json` and the client's request. Every field is described in `schema/instance.schema.json` and `schema/brand.schema.json`. Use only ids the client gave. For a container or GA4 property they do not have yet write `"new"` (`web`, `server`, `ga4_measurement_id`, `gtmId`): `publish` makes it and writes the id. Ask for the pixel.
2. **Edit** the brand file that owns the host. Files reject unknown fields.
3. **Check** (files only, no keys): `npm run trackstack -- check --instance <dir>`
   - exit 0: `ok`, sometimes after `warning:` lines; tell the client about those.
   - exit 1: every problem at once, e.g. `example/site-and-shop: blog.example.org is new in this group; raise revision …`. Fix and run again.
   - `check` compares with the last publication (`consent-lock.json` in `<dir>`). Without that file it cannot notice a missing `revision`: ask whether the banner is already live and raise it yourself.
4. **Plan** (reads the live containers, writes nothing): `npm run trackstack -- plan --instance <dir>`
   - exit 0: `no differences` under each `== <brand> web|server GTM-…`.
   - `+ container "…"` and `+ Analytics property "…"` are what `publish` will make for `"new"`; show them too.
   - exit 2: lines such as `+ tag "Meta Pixel - Lead (marketing consent)"` (`+` new, `~` changed, `-` removed).
   - exit 1: a message names what is missing, usually a key.
5. **Show the client the differences** and wait for a clear yes. `plan` covers the containers only, so show the banner side from `git diff` of `<dir>`: which hosts, which texts, whether visitors are asked again. If `plan` could not run for lack of keys, say that the containers were not compared and run it before you ask for the yes.
6. **Publish**, after that yes: `npm run trackstack -- publish --instance <dir>`
   - exit 0: `banner: done`, `<brand> web GTM-…: done`, `<host>: ok`, then `Left to do by hand:`. Pass that list on to the client. (`hosting.type` `files`: it also lists the files to upload; `server`: the steps to start `dist/server/`.)
   - exit 3: everything is published and only what the client runs does not answer. A measurement server with `NO ANSWER`: normal before it runs, otherwise events are lost. `hosting.type` `server` with `DIFFERENT` hosts: the client copies `server.mjs` and `compose.yaml` (only these two) from `<dir>/dist/server/` to their server, runs `docker compose up -d --force-recreate`, passes `/_c/*` to it (`docs/client-setup.md`, path C); then `status`. Their log is read there: `docker compose exec consent node server.mjs decisions|erase <consentId>`.
   - exit 1: see below, or a line of the report says `DIFFERENT`.
   - Then commit `<dir>` without `dist/`: `consent-lock.json` is what lets `check` know who was already asked.
7. **Status**: `npm run trackstack -- status --instance <dir>`
   - exit 0: every host, container and measurement server is `ok`.
   - exit 1: `DIFFERENT`, `NO ANSWER`, `Nothing is published from this directory yet.` or `The files changed since the last publication: run publish.`

## What needs the client's yes

- `publish` changes their real Cloudflare and Tag Manager accounts, which visitors use at once. One yes covers the differences you showed; after further edits, show them again. The same holds for `npm run gtm -- apply` and the `deploy` commands.
- A higher `revision` asks every visitor of the group again, and some will answer differently. Say so when you show the change.

## Keys

`check` needs none. For `plan`, `publish` and `status` give the client the **names**; they set the values themselves, in their own terminal, then start you from it or run the command themselves. Values stay out of the chat and the files.

| Variable | What it holds |
|---|---|
| `GTM_SA_KEY` or `GTM_SA_BW_ENTRY` | Google service account key (JSON), or the password manager entry holding it |
| `CLOUDFLARE_API_TOKEN` | Cloudflare token (`publish` with `hosting.type` `cloudflare`) |
| `TRACKSTACK_SECRET_<ENTRY>` | Meta Conversions API token; `<ENTRY>` is `capi_token_entry` in capitals, every other character `_`: `Meta CAPI Token - Example` → `TRACKSTACK_SECRET_META_CAPI_TOKEN___EXAMPLE` |
| `META_AD_ACCOUNT_ID` | id, not a secret: the ad account a new pixel goes into, when the key sees several |
| `TRACKSTACK_LICENSE` | license, only above the free limit |
| `GTM_ACCOUNT_ID`, `GA_ACCOUNT_ID` | ids, not secrets: which account `"new"` goes into, when the key sees several |

For `"new"` the client first makes the service account administrator of the Tag Manager account and Editor of the Analytics account, with the Google Analytics Admin API switched on. `"meta_pixel_id": "new"` needs `capi_token_entry` holding a system user token with `ads_management`, with an ad account assigned while the pixel is made. A pixel cannot be deleted: show the client what `plan` lists, as an existing number can replace `new`.

A new server container needs `CONTAINER_CONFIG` on its server: the client runs `npm run --silent trackstack -- server-config --instance <dir>` themselves; the value stays out of the chat. `--json` adds the addresses the server has to answer on, for a script.

## Tasks

Each fragment shows what changes in `examples/client/brands/example.json`. Objects show only the changed keys; a list is written whole, except `groups` (find the one with that `id`) and `tracking` (with that `source_brand`).

<example>

Client: "Add blog.example.org, with the same consent as the shop. It has its own container."

A new host raises `revision` to one never used in this brand (highest + 1), because earlier decisions did not cover it. With its own `tracking` entry set `sgtm_url`: without it the events go to `https://t.<domain>`, here `t.blog.example.org`, which does not exist.

```json
{
  "groups": [{ "id": "site-and-shop", "consent": { "revision": 2 }, "sites": [
    { "hosts": ["example.org", "www.example.org"], "gtmId": "GTM-AAA111", "gtmPath": "/x1y2/", "umami": { "websiteId": "00000000-0000-4000-8000-000000000001" } },
    { "hosts": ["shop.example.org"], "gtmId": "GTM-AAA111" },
    { "hosts": ["blog.example.org"], "gtmId": "GTM-CCC333" }
  ] }],
  "tracking": [{ "source_brand": "example-blog", "label": "Example blog", "domain": "blog.example.org", "sgtm_url": "https://t.example.org", "web": "GTM-CCC333", "server": "GTM-BBB222", "ga4_measurement_id": "G-EXAMPLE002", "meta_pixel_id": "100000000000001", "capi_token_entry": "Meta CAPI Token - Example" }]
}
```

A host on a container the group already uses needs only its line in `sites` with that `gtmId` and the higher `revision`, no `tracking` entry; ask the client which container the site loads.

Check: `ok`; `plan` lists the new container. Tell the client: a proxied DNS record for the host, the service account added to GTM-CCC333 with Publish, `<script src="/_c/consent.js"></script>` high in `<head>`.

</example>

<example>

Client: "Count newsletter signups as Lead."

```json
{ "tracking": [{ "source_brand": "example", "conversions": [
  { "event": "purchase", "meta": "Purchase", "params": { "value": "{{DLV - ecommerce.value}}", "currency": "EUR" } },
  { "event": "newsletter_signup", "meta": "Lead", "ga4": "generate_lead" }
] }] }
```

`meta` sends it to Meta, `ga4` also to Google Analytics. Check: `plan` shows `+ trigger "Example - newsletter_signup"`, `+ tag "Meta Pixel - Lead (marketing consent)"` and `+ tag "GA4 Event - newsletter_signup → generate_lead"`. The count starts once the site runs `dataLayer.push({ event: 'newsletter_signup' })` after a successful signup: ask for that or add it to the site. To have Google Analytics report it as a conversion, the client marks `generate_lead` as a key event there.

</example>

<example>

Client: "Stop counting purchases."

```json
{ "tracking": [{ "source_brand": "example", "conversions": [] }] }
```

Check: `plan` shows `- tag "Meta Pixel - Purchase (marketing consent)"` and `- trigger "Example - purchase"`. TrackStack removes what an earlier publication from `<dir>` made; a tag made another way goes by its exact name into `retire.tag`.

</example>

<example>

Client: "Change the banner text."

Decide what changes: the wording, or what visitors agree to. `check` notices changes to `consentModal.description` and `preferencesModal.sections` after a publication; titles and buttons are free.

A fix that keeps the meaning (a typo, clearer words): keep `revision` and add `--same-meaning` to both commands, `check --same-meaning` and `publish --same-meaning`.

```json
{ "groups": [{ "id": "site-and-shop", "consent": { "translations": { "en": { "consentModal": { "description": "We use cookies for statistics and for ad measurement, only if you agree." } } } } }] }
```

A new purpose, vendor or kind of data: raise `revision`, so visitors are asked again.

```json
{ "groups": [{ "id": "site-and-shop", "consent": { "revision": 2, "translations": { "en": { "consentModal": { "description": "We use cookies for statistics, ad measurement and personalised ads, only if you agree." } } } } }] }
```

When unsure which it is, ask the client.

</example>

## When publish refuses

- **`Nothing was published. To do:`** followed by a list: nothing changed anywhere. Keys: give the client the variable names. Access (a container `is not visible`, a Cloudflare account): the client grants what the line says. File problems: fix them and `check`.
- **License** (`this publication adds consent group …` or `domain …`): the free version covers one consent group and one registrable domain. The client chooses: keep the change within it, or set `TRACKSTACK_LICENSE` (`README.md`, "License"). What is already published can still be updated.
- **Stopped halfway** (`<step>: failed`, then `Fix it and run: … --resume`): earlier steps are live. After fixing the cause outside the files (access, a service outage) run `publish --resume --instance <dir>`: it finishes the **saved** files of that attempt. When the fix is in the files, run `check`, `plan`, ask again and run `publish` without `--resume`.

More: `docs/client-setup.md` (setup, rollback), `docs/gtm-templates.md` (every `tracking` option), `cookiestack-edge/README.md` (all `check` rules), `docs/license.md`.
