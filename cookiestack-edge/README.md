# cookiestack-edge

A Cloudflare Worker, or a small Node.js server on your own machine, that serves the `site-consent` module from the site's own domain (`/_c/consent.js`), in the version and with the settings assigned to each host. The code is here; an **instance** is a directory holding only data, passed with `--instance`. Example: `../examples/client/`.

Run the commands below in this directory after `npm ci` here and in the repository root. Requires Node.js 26+.

## Instance

```
<instance>/
  instance.json          hosting, moduleVersion, shared sgtmOrigins and umamiSrc, moduleOnlyHosts, consentLog
  brands/<brand>.json    schemaVersion, id, groups[{ id, consent, sites[{ hosts, gtmId, gtmPath, umami, sourceBrand, sgtmOrigins, ownCookieBefore }] }], tracking[]
  consent-lock.json      record of every publication: what visitors were asked (written by `deploy`, keep it in git)
  consent-texts.json     every banner text that was published, and to which hosts from when (written by `deploy`, keep it in git)
```

- `hosting` says where the banner lives:

  ```json
  { "schemaVersion": 1, "hosting": { "type": "cloudflare", "worker": "mybrand-consent", "account_id": "<Account ID>", "databaseId": "<D1 database, for a consent log>" }, "moduleVersion": "0.6.0", "consentLog": { "days": 400 } }
  { "schemaVersion": 1, "hosting": { "type": "server" }, "moduleVersion": "0.6.0", "consentLog": {} }
  { "schemaVersion": 1, "hosting": { "type": "files" }, "moduleVersion": "0.6.0" }
  ```

  `cloudflare` is the Worker described here; `databaseId` is needed only with `consentLog`. `server` runs the same code on your own machine (`server/`): `deploy` writes `dist/server/` (`server.mjs`, `compose.yaml`) without a token, `build` writes only `hosts/`, the log is a SQLite file there, and `gtmPath` is rejected ([setup](../docs/client-setup.md#4a-path-c-your-own-server-with-docker)). `files` is any web server: `build` writes `hosts/<host>/_c/consent.js` for you to upload; `deploy`, `status` (without `--copies`) and the gateway commands are refused, publication from code publishes the Tag Manager containers only, and `gtmPath` and `consentLog` are unavailable with static files. The older notation (`worker` and `account_id` at the top, `consentLog.databaseId`) still loads and means `cloudflare`; a file uses one of the two, not both.
- `consent` holds the settings of a consent group (`tools`, `revision`, `cookie`, `policyHref`, `lang`, `translations`, `sgtmOrigins`; field meanings: `../packages/site-consent/README.md`; and `theme`, below). `sites` holds what differs between hosts.
- A group is one decision of a visitor. Membership is an explicit list of hosts.
- `sites[].ownCookieBefore: true`: the host kept a consent cookie for itself before the group got `cookie.domain`. The module reads the oldest cookie of its name, so the served file removes that old one before the module starts. Next to a shared cookie only what both accept stays (a refusal wins); a lone refusal of everything moves to the shared domain; a lone acceptance stays with the host. Do not remove the flag before `cookie.days` have passed.
- `tracking`: one entry per web container, read by `npm run gtm` in the root (fields: [GTM templates](../docs/gtm-templates.md), schema `Brand` in `../gtm/lib.ts`). `source_brand` is unique in the instance. A brand without a banner has `"groups": []`.
- `gtmPath` and `gtmId` in `sites` define the Google tag gateway paths (`../gtm-gateway/README.md`).
- `moduleOnlyHosts` get the bare module and carry their settings in a block in the page.
- `check` warns about a container in `sites[].gtmId` without a `tracking` entry (you may manage that container by hand).
- `check` rejects: an invalid `tracking` entry (including unknown fields and a repeated `source_brand`); a brand with neither `groups` nor `tracking`; a repeated group id; a `moduleVersion` missing from `versions/`; `gtmPath` without `gtmId`; two containers on one path of one zone; a host listed twice; one cookie name used by two groups under one domain; relative links in a group with several hosts; tools without `sgtmOrigins` (`[]` = no measurement server) or without `gtmId`; a new host in a group under a revision that was already published (see below); Umami without a script address; a group spanning several registrable domains; a host outside `cookie.domain`; several hosts (other than a `www` pair) without `cookie.domain`; `ownCookieBefore` without `cookie.domain`; unknown fields; and everything the module itself rejects.

## Theme

```json
"consent": { "theme": { "accent": "#1b2a6b", "background": "#ffffff", "text": "#202124", "radius": 12 } }
```

All four fields are optional. Colours are `#rrggbb`; `radius` is the corner radius of the banner and its buttons in px (0–32).

- `accent` colours the main buttons, switches and links. The button text becomes white or dark, whichever reads better.
- `background` or `text` also recolours the secondary buttons, category blocks and separators. Without an `accent` the main buttons then take the text colour.
- `check` rejects a contrast below 4.5:1: of the button text on the accent, or of the text on the background and the buttons shaded from the two.
- The served file writes the theme as `--cc-*` variables into the `visitor-prefs-styles` block. A page's own block stays and its rules win.
- Without `theme` the file is the same as before. A new colour does not ask visitors again.

## Commands

| Command | What it does |
|---|---|
| `npm run check -- --instance <dir>` | validates the instance |
| `… check\|build\|deploy\|sync -- --instance <dir> --same-meaning` | accepts changed consent texts under a published revision (see [Changing the consent texts](#changing-the-consent-texts)) |
| `npm run build -- --instance <dir>` | writes to `<dir>/dist/`: `hosts/<host>/_c/consent.js`, the Worker and `wrangler.jsonc` with its routes |
| `npm run deploy -- --instance <dir>` | `build`, records `consent-lock.json` and `consent-texts.json`, deploys and switches the routes to fail open |
| `npm run deploy -- --instance <directory> --content-only` | the same without routes: a token with the Editor role for this one Worker is enough. The usual publication while the list of hosts stays the same; a new host needs a full `deploy` |
| `npm run status -- --instance <dir>` | compares what the hosts serve with what they should (version, and content byte for byte) |
| `npm run sync -- --instance <dir> --host <host> --to <site repo> [--copy <path>]` | writes the fallback copy and the CSP settings into the site repository, lists only what changed |
| `npm run status -- --instance <dir> --host <host> --copies <site repo or copy file> [--copy <path>]` | offline: lists outdated files in the site repository (exit code 1) |

`deploy`, and with `hosting.type: "files"` also `build` and `sync`, publish: beyond one consent group or one domain over all your instances they need `TRACKSTACK_LICENSE`. What is already published can always be updated ([License](../README.md#license)).

## The site repository

- `public/_c/consent.js` is the fallback copy for this host. With `server` it matches the live file byte for byte, including `forgetPath` and, when enabled, the consent log settings. With `cloudflare` or `files` the copy omits both. For another layout use `--copy _c/consent.js` (a path inside the repository, also for `status --copies`).
- `src/trackstack.json`: what the site build computes its CSP from (`consentCspSources`): container, GTM path, tools, measurement server, Umami. It has no `tracking` and no other hosts, so it may live in a public repository.

After changing a brand file run `sync`. Text only: `deploy` is enough, the copy refreshes at the next publication of the site. New tool or container: publish the site with the new CSP first, then `deploy` the Worker. Removing a tool is the other way round: `deploy` first, then the site.

## How it works

- `GET|HEAD https://<host>/_c/consent.js` returns the host's file. Headers: `content-type: text/javascript; charset=utf-8`, `cache-control: public, max-age=300`, `etag` (the version, plus a content fingerprint when settings are built in), `x-cookiestack: <version>`. `If-None-Match` with that tag returns 304.
- `POST https://<host>/_c/forget?analytics&marketing` returns 204 with `Set-Cookie` headers expiring the measurement server's cookies of the refused categories (`analytics`: `FPID`, `FPLC`; `marketing`: `_gtmeec`): `Domain=<zone of the host>; Path=/; Secure; HttpOnly`, `cache-control: no-store`. Same site only (`Sec-Fetch-Site: same-origin`, or a matching `Origin` when that header is absent), otherwise 403. Both the Worker and the Node server answer this request. Needs module 0.4.3 or newer.
- Host outside the instance or another path: 404. Another method: 405.
- Requests are not logged (observability and logpush off, no `console.*`). What a visitor chose is stored only with a [consent log](#consent-log).
- When the Worker fails or the request limit is reached (fail open route), the request goes to the origin. The site keeps a **fallback copy** of `/_c/consent.js` there. With `server`, configure the proxy to serve that copy during outages. After a 502, the browser retries cookie removal on the next page load if local storage is available. From module 0.6.0, log retries end when the page closes or reloads.

## The file with settings

- A page loads only `<script src="/_c/consent.js">`. Its `visitor-prefs-config` block can set `lang`. It can also set `policyHref` when the file has no consent log. The style block and the settings link work as usual.
- The file acts only on the hosts of its group and stays silent elsewhere.
- Preview on another host (localhost, a deployment preview): add `?consent-preview` to the address. It shows the banner without Umami and the GTM path, with a stand-in container `GTM-PREVIEW` (Google answers it with an error after consent) and a separate cookie `<name>_preview`.
- With `"hosting": { "type": "files" }`, upload the files from `dist/hosts/<host>/` to your own server. This mode cannot expire the measurement server's cookies.

## Versions are stored in the Worker

The files `versions/<version>.txt` are bundled into the Worker as text modules: one source of truth, no second resource or token, and the registry deploys atomically with the files. Roll back with `wrangler rollback` (the previous Worker version with its registry), or change `moduleVersion` and `deploy`. Each file adds about 70 kB to the Worker bundle, and old versions stay until you remove them.

## Releasing a new module version

1. In the repository root: `npm run build` (output in `dist/site-consent/visitor-prefs.js`).
2. Here: `npm run add-version` (version from `packages/site-consent/package.json`; optionally `-- <file> <version>`). The same version with different content is refused.
3. Set `moduleVersion` in `instance.json`.
4. `npm test && npm run typecheck`, then `deploy` and `status`.

## Adding a site

Add the host to `sites` of a group (or to `moduleOnlyHosts`), `deploy`, add `<script src="/_c/consent.js">` to the site and put a fallback copy under the same path (`sync`). The zone of the host (registrable domain) must be in the account named by `hosting.account_id`.

A new host in an existing group (also after merging groups) needs a `revision` in that group's `consent` that was never used before: earlier decisions did not cover this host, so visitors must be asked again.

`consent-lock.json` enforces this. It is a list of publications `{ cookie, revision, hosts, purposes }`, one entry per combination of group cookie (name and registrable domain), resulting revision, hosts and consent texts. Entries are only added; a rehearsal in the simulator marks its new entry `rehearsal: true`, and a real release of the same hosts and texts replaces it. When you revert a settings change, keep the current `consent-lock.json`. A consent in a browser may come from any entry, and the module carries it over when a cookie is renamed. So `check`, `build` and `deploy` take all entries with the current revision that have the same cookie or a shared host, and reject a host missing from any of them. Removing a host and returning to an earlier revision with the same hosts and texts pass.

`deploy` writes the file before publishing, because a publication interrupted halfway may already be live. Commit it also after a failed `deploy`; do not edit it by hand.

## Changing the consent texts

`purposes` in `consent-lock.json` is a SHA-256 of the texts that say what a visitor agrees to: `consentModal.description` and `preferencesModal.sections` of every language, or the revision of the built-in text. When they change and the resulting revision stays the same, `check`, `build` and `deploy` stop: raise `revision`, so visitors are asked again. This includes replacing the built-in text with your own under a number that was already published. Titles, buttons, the footer and the theme may change freely.

For a fix that keeps the meaning, such as a typo, run the command with `--same-meaning` (`npm run deploy -- --instance <dir> --same-meaning`); the next `deploy` records the new fingerprint and later commands need no flag. Entries written before this field pass and get it at the next `deploy`.

## Archive of banner texts

`deploy` (and a publication of the panel to the real accounts, not a rehearsal) writes `consent-texts.json` before publishing:

- `texts`: the full banner and settings text under the SHA-256 of `{ version, lang, tools, text }`, for own `translations` and for the built-in PL and EN.
- `publications`: `{ time (UTC), brand, group, hosts, texts: { lang: hash } }`. A publication without a change adds nothing; a return to an earlier text adds an entry with its old hash. Nothing is removed. A publication that failed halfway stays, because it may already be live.

It is what an entry of the [consent log](#consent-log) points at. `versions/text-revisions.json` (written by `add-version`) names the built-in text of each module version; `deploy` stops when `moduleVersion` shows another one than this code.

## Consent log

[Privacy policy templates and visitor requests](../docs/consent-log-policy.md) for site owners.

Off by default. With it, every consent of a visitor and every withdrawal becomes one row in a database of yours: D1 in your own Cloudflare account, or SQLite on your own server (`hosting.type: "server"`, where the steps, reading and removal of one person and backups are in [path C](../docs/client-setup.md#4a-path-c-your-own-server-with-docker)). The rest of this section describes Cloudflare; what is stored, for how long and the route are the same on both. It needs module 0.5.0 or newer; `check` names the one that does not. What follows about the browser is true from 0.6.0.

A first or repeated refusal is not logged. A choice without any purpose is logged only when the choice saved before had a purpose (a withdrawal, or a refusal when asked again after a changed revision). Each visitor with a saved choice sees its number (the consent ID) in the settings. An older module still sends a first refusal: the route answers 204 and stores nothing. During an outage a single consent or withdrawal can have no entry, while the choice itself works.

`npm run trackstack -- publish` in the repository root does steps 1 and 2 itself when `consentLog` is set and `hosting.databaseId` is missing. By hand:

1. Create the database: `npx wrangler d1 create mybrand-consent-log --jurisdiction=eu` (a key with D1 Edit). `publish` makes it the same way: the database runs and keeps its data in the European Union. The jurisdiction is chosen when the database is created and cannot be added later.
2. In `instance.json` add `"databaseId": "<database_id from step 1>"` to `hosting`, and `"consentLog": {}` next to it.
3. `npm run check`, then publish as usual (`deploy`, `deploy -- --content-only` or the panel). The Worker makes its table itself; publication needs the same key permissions as without the log.

**Some sites first.** `"consentLog": { "groups": ["example/app"] }` turns the log on for the named groups only (`<brand>/<group>`, as in the brand files), in either notation of where the banner lives. Without the list every group has it. The other hosts get the same file as without a log and `POST /_c/log` answers them 404. `check` stops at a name that is no group of the instance and at a group without a banner. The days are still counted over every group.

To take one group off the list, remove its name and publish: the Worker stores nothing more for its hosts, and a page stops sending once it loads the new file (the old one may stay in the browser cache for 5 minutes, and in an open tab until it is reloaded). A choice such a page still sends gets 404 and is not stored; it can be stored only if the group returns to the list while that page is still open. Rows already stored are still deleted by date as long as the log is on in another group. Removing the last name is not possible (the list may not be empty): remove `consentLog` instead, see below.

**What is stored:** event ID, consent ID (the one in the consent cookie), host, `brand/group`, hash of the shown text (look it up in `consent-texts.json`), accepted purposes, action (`first`, `again`, `change`, `withdraw`) and the time of receipt (UTC, milliseconds). No IP address, page address or device data. The IP address is used only as the key of the request limit (10 write attempts per 60 seconds per host and address, for IPv6 per /64 network; requests refused before the database do not count). At each location, Cloudflare keeps a separate, approximate count of write attempts, including retries. A choice made without network waits in the open page and is lost if the page is closed or reloaded first.

**Reconstructing the banner.** Find the entry's `variant` in `consent-texts.json` under `texts`. In `text.consentModal.description`, replace `{{revisionMessage}}` with `text.consentModal.revisionMessage` (or an empty string if absent) for `again`, and with an empty string otherwise. Vanilla CookieConsent 3.3.1 asks again with that message when the cookie has a nonempty string `consentId` and a different revision. The archived footer supplies the policy link. For built-in text, set `consent.policyHref` in the brand file. With the log on, the Worker takes only `lang` from the page's settings block.

**How long:** `consentLog.days` from receipt; by default the longest `cookie.days` of the instance (of all groups, listed or not: deletion by date covers the whole database), and a shorter value is rejected. When the consent file is fetched or a choice arrives, the Worker deletes older rows in the background without a cron trigger. The response does not wait for deletion. Each running copy normally deletes rows at most once in 24 hours. If deletion fails, that copy waits at least an hour from the time of the failure before trying again. The failure is not reported and changes nothing for the visitor. A site that nobody visits keeps the old rows until the next visit: if it is closed or no longer loads the file, delete the database (`npx wrangler d1 delete <name>`) or the rows (`npx wrangler d1 execute <name> --remote --command "DELETE FROM decisions"`). Lowering `cookie.days` lowers the default, which also applies to rows already stored: set `consentLog.days` to keep them as long as before.

**The route** `POST /_c/log` (own pages only): 204 stored or repeated, 409 same event ID with other content, 400 invalid, 413 over 1000 bytes, 403 other site, 405 other method, 404 host without a banner or outside `consentLog.groups`, 429 too many, 503 try again (database down, or a text this Worker version does not know yet). The Worker refuses a declared length over 1000 bytes without reading the body, and otherwise stops reading past 1000 bytes. The request limit comes last, after validation and the text check, so 429 is only for a request that would go to the database.

After 403, 429 or 503 the open page retries pending entries in order on the `online` event or the next choice that keeps the page open. If a choice triggers a reload, the module sends only the latest choice and drops pending retries. An earlier unsent consent may therefore have no entry. Requests already in flight continue.

**Cloudflare plan.** A logged choice is 3 rows written in D1 (the table and two indexes), its removal by date 1. The Free plan allows 100,000 rows written a day for the whole account; once they are used up, D1 refuses queries until midnight UTC. Consent keeps working then, choices made in that time are logged only if their page is still open when the database answers again, and the removal of a person's data has to be repeated after midnight. Free is enough for about 25,000 logged choices a day; an account with more traffic, or one under attack, needs Workers Paid (from USD 5 a month).

<a name="one-person"></a>

**One person.** The log lists `first` before all other entries, then sorts the rest by receipt time (`received`). A network delay or a retry from another open tab can give an earlier choice a later `received` timestamp. The log does not correct this for `again` or `change`.

`decisionsOf(dir, targets, consentId)` and `eraseDecisions(dir, targets, consentId)` in `../operations.ts` read and remove one person's entries across all groups in the client's database, including former groups. Removal checks the whole database for that ID again. Both operations use the Cloudflare API with a key that has D1 Edit. There is no public route for them. Verify who is asking first. An entry still waiting in a page that person has open can arrive after the removal: ask them to close it, or repeat the removal later.

**Time Travel:** D1 can restore the database to any minute of the last 7 days (Workers Free) or 30 days (Paid), removed rows included. After a restore, repeat the removals before using the data.

**Turning it off:** remove `consentLog` and publish (`hosting.databaseId` may stay). The route is gone and pages stop sending once they load the new file; a choice still waiting in an open page may be stored if the log comes back before the page is closed. The rows stay and are no longer deleted by date: delete the database (`npx wrangler d1 delete <name>`) or keep it on your own terms.

## Your own instance

Step by step, with and without Cloudflare: [../docs/client-setup.md](../docs/client-setup.md).

Copy `../examples/client/` into your repository, put in your data and set `CLOUDFLARE_API_TOKEN` (Workers Scripts: Edit; Workers Routes: Edit on the zones; Zone: Read). The right to edit routes lets its holder put any page in the zone, so keep that token only for adding hosts, and create a second one for `--content-only`: Individual Workers Editor, this Worker only.

## Routes and limits

Routes follow from the hosts. `wrangler deploy` creates routes as fail closed, so `npm run deploy` switches them to fail open (`scripts/fail-open.mjs`). Do not deploy with `wrangler deploy` alone. The Free plan allows 100,000 Workers requests a day per account, shared with your other Workers.
