# Setting up consent for a site

Result: the site and the shop (say `example.org` and `shop.example.org`) show one consent banner, the decision is shared, and Google and Meta start only after consent.

## 1. What you need

- Node.js 26+ and this repository.
- A GTM web container for each site (or `"new"`, [below](#let-publish-make-the-containers-and-the-ga4-property)); the site and the shop may share one. After any consent (also statistics only) the whole container loads, so its Meta Pixel tag must fire on the `cookieconsent_change` event only when `cookie_categories` contains `marketing` (step 7 sets this up).
- The address of your server-side GTM (`https://…`), or the decision to have none (`[]`).
- The full address of the privacy policy (`https://…`).
- Access to the code or server of every site.
- A license, if this goes beyond one consent group or one domain: both are free once per person or company that publishes, counted over all clients. Put the token in `TRACKSTACK_LICENSE` ([what it covers](../README.md#license)). `npm run trackstack -- publish`, `deploy`, `gtm -- apply --publish` and, with plain files (path B), `build` and `sync` check it before they publish. The example instance has one group and one domain, so it is free.

The short way, after the directory of step 2 is filled: set the keys and run `npm run trackstack -- publish --instance "$INST"` in `$KIT` ([Quick start](../README.md#quick-start)). It does steps 3, 4 and 7 at once, names everything that is missing and ends with what is left (steps 5 and 6; with `gtmPath` also the gateway from step 3). The commands below are the same steps one by one.

## 2. The instance in your repository

An instance is a directory holding only data. Set the paths and create it from the example:

```sh
export KIT=/path/to/trackstack
export SITE_REPO=/path/to/your-repo
export INST="$SITE_REPO/trackstack"
cd "$KIT" && npm ci && (cd cookiestack-edge && npm ci)
cp -R "$KIT/examples/client" "$INST"      # path C, your own server: examples/server
mv "$INST/brands/example.json" "$INST/brands/mybrand.json"   # name it after your brand
echo 'trackstack/dist/' >> "$SITE_REPO/.gitignore"
```

`examples/client` is a site and a shop on Cloudflare with their own banner texts. `examples/server` is one site on your own server with the built-in texts, a consent log, a measurement server, and containers and a GA4 property that `publish` makes.

`$INST/instance.json`:

| Field | Value |
|---|---|
| `hosting` | path A: `{ "type": "cloudflare", "worker": "mybrand-consent", "account_id": "…" }` (`worker`: lowercase letters, digits, `-`; `account_id`: Account ID from the Cloudflare dashboard). Path B: `{ "type": "files" }`. Path C: `{ "type": "server" }` |
| `moduleVersion` | the newest version in `cookiestack-edge/versions/` |
| `sgtmOrigins` | `["https://t.your-domain"]` or `[]`; any name under your domain works, then also write it as `sgtm_url` in `tracking` |
| `umamiSrc` | address of your Umami `script.js`; without Umami remove this field and every `umami` in the brand file |

`$INST/brands/mybrand.json`:

| Field | Value |
|---|---|
| `id`, `groups[].id` | your own names |
| `tools` | what the container really loads: `ga4`, `meta-pixel`, `tiktok-pixel` |
| `revision` | start at `1`; the rule is in step 8 |
| `cookie` | `name` (e.g. `mybrand_consent`; name it in the privacy policy too), `days`, `domain` (only to share the decision between subdomains, e.g. `example.org` for the site and `shop.example.org`; without it the cookie stays on the host that set it), `storageKey` (copy of the decision in the browser) |
| `policyHref` | privacy policy address |
| `translations` | your own texts; the example has English only, with `example.org` links. Remove the whole field to get the built-in Polish/English text chosen by `<html lang>` (other languages get Polish) |
| `sites[].hosts` | every host of the site, including `www` |
| `sites[].gtmId` | container id (shown in GTM next to the container name) |
| `sites[].gtmPath` | optional, path A only (step 3); otherwise remove |
| `sites[].umami.websiteId` | website id from Umami |
| `tracking` | only if step 7 manages the containers; otherwise remove |

To keep a record of consents and their withdrawals, see [Consent log](../cookiestack-edge/README.md#consent-log) (optional, off by default). See the [policy templates and steps for visitor requests](consent-log-policy.md).

**One group or several?** A group is one decision of a visitor. A site and a shop with the same data controller, policy and tools: one group with `cookie.domain`. An application with other terms or tools: its own group with its own cookie name. One group cannot cover two different domains.

**A second group (needs a [license](../README.md#license)).** For an application with its own banner, add this object to `groups` in the brand file:

```json
{
  "id": "app",
  "consent": { "tools": ["ga4"], "revision": 1, "cookie": { "name": "example_app_consent" }, "policyHref": "https://app.example.org/privacy" },
  "sites": [{ "hosts": ["app.example.org"], "gtmId": "GTM-CCC333" }]
}
```

To have TrackStack manage its container too (step 7), add this entry to `tracking`:

```json
{ "source_brand": "example-app", "label": "Example app", "domain": "app.example.org", "sgtm_url": "https://t.example.org", "web": "GTM-CCC333", "ga4_measurement_id": "G-EXAMPLE002", "meta_pixel_id": "100000000000001" }
```

```sh
cd "$KIT/cookiestack-edge"
npm run check -- --instance "$INST"    # expected: ok: <number of hosts> hosts
```

With an id still `"new"` (as in `examples/server`) run `npm run trackstack -- check --instance "$INST"` in `$KIT` instead; it ends with `ok`.

`warning: GTM-…: no entry in tracking` is fine when you manage the container by hand.

### Let `publish` make the containers and the GA4 property

With a `tracking` entry you can write `"new"` instead of an id: `web`, `server`, `ga4_measurement_id`, and `gtmId` of a site (the web container of the `tracking` entry whose `domain` covers its host). `npm run trackstack -- publish` then makes what is missing, writes the ids into the brand file (nothing else in it changes) and publishes. Only the exact word `new` does this. `check` and `plan` work before that; `plan` lists what will be made. The `npm run` commands of `cookiestack-edge` and `gtm` and publishing from code need the ids. `meta_pixel_id` takes `"new"` too: [the Meta key](#the-meta-key-and-a-pixel-made-for-you).

Give the e-mail of the service account first:

- **Tag Manager:** administrator of the account.
- **Analytics** (for `"ga4_measurement_id": "new"`): Editor of the account, and switch on the Google Analytics Admin API for the project of the key.

When the service account sees several accounts, set `GTM_ACCOUNT_ID` or `GA_ACCOUNT_ID`; the refusal lists them. The containers are named `TrackStack <domain> web` and `TrackStack <domain> server`, the property `TrackStack <domain>`; a later run takes what has that name instead of making another. A new property gets the time zone of the computer that runs `publish` (change it in Analytics > Admin > Property details) and US dollars as its currency.

A new server container still needs a running server. `npm run --silent trackstack -- server-config --instance "$INST"` prints the value for its `CONTAINER_CONFIG` (with several servers one `GTM-… <value>` per line). The value opens the configuration of the container: keep it out of logs and files in the repository.

For a script that sets up the server, `server-config --json` prints one entry per server container, with the addresses it has to answer on:

```json
[{ "id": "GTM-…", "urls": ["https://t.example.org"], "config": "…" }]
```

`publish` tells such a script how it went by its exit code: `0` everything answers; `3` everything is published and only a measurement server does not answer yet, as on the first run, before the server exists; `1` anything else, for example a failed step or a host marked `DIFFERENT`.

### The Meta key, and a pixel made for you

One key does everything with Meta: the server container sends events with it, and `publish` uses it to look at the pixel. Make it for this pixel alone: the key lies in the server container, so everyone with access to the container can read it.

1. In Meta: **Business settings → System users → Add**, a system user used by nothing else.
2. **Assign assets** → the pixel, with "Manage pixel".
3. **Generate new token** with `ads_management`, and save it in the password manager entry named in `capi_token_entry`.

A token made in Events Manager (**the pixel → Settings → Conversions API**) sends events too, but nobody can check from outside what it reaches: `publish` says so and goes on. A pixel the key cannot use is listed under "Left to do by hand" and stops nothing.

To have the pixel made, write `"meta_pixel_id": "new"` (`capi_token_entry` is then required, with a server container or without). The key has to be a system user token with `ads_management`, and it needs an ad account: assign it under **Assign assets** for the time of making the pixel, and remove it afterwards. `plan` shows the name `TrackStack <domain>`, the ad account and the pixels it already has, any of which you can write instead of `new`. `publish` takes the pixel of that name or asks Meta for one, once, and writes its number into the brand file. **A pixel cannot be deleted.** With several ad accounts set `META_AD_ACCOUNT_ID`.

## 3. Path A: with Cloudflare

You need: the domain in your Cloudflare account, the DNS record of every host proxied (orange cloud), and an API token with **Workers Scripts: Edit**, **Workers Routes: Edit** (on the zones) and **Zone: Read**. Keep the token in an environment variable only, never in a file.

```sh
cd "$KIT/cookiestack-edge"
export CLOUDFLARE_API_TOKEN=…
npm run deploy -- --instance "$INST"
git -C "$SITE_REPO" add trackstack && git -C "$SITE_REPO" commit -m "Consent settings"   # also after a failed deploy
npm run status -- --instance "$INST"    # every host: live = expected
npm run sync -- --instance "$INST" --host example.org --to /path/to/site-repo
```

- `deploy` writes `consent-lock.json` (what visitors were asked, on which hosts) before publishing. Always commit it and do not edit it by hand.
- `deploy` ends with `fail open: …` lines. On an error, fix the named route or permission and run it again. Do not deploy with `wrangler deploy` alone.
- `sync` (run it per host, the files differ) writes `public/_c/consent.js`, the fallback copy for a Worker failure or the request limit, and `src/trackstack.json` for the CSP. For another layout: `--copy _c/consent.js`. Without a repository (e.g. WordPress): point `--to` at an empty directory and upload the file to the server.

**Optional: GTM from your own domain.** Set `gtmPath` in `sites[]` (a random directory, e.g. `/x1y2/`), switch off "Google tag gateway" in the Cloudflare dashboard and deploy the second Worker (same token; named `gtm-gateway`):

```sh
cd "$KIT/gtm-gateway" && npm ci && npm run deploy -- --instance "$INST"
curl https://example.org/x1y2/healthy    # ok
```

Details: [gtm-gateway/README.md](../gtm-gateway/README.md).

## 4. Path B: without Cloudflare

Set `"hosting": { "type": "files" }` in `instance.json`, and remove every `gtmPath` from the brand file and `consentLog` from `instance.json` (they need a Worker).

```sh
cd "$KIT/cookiestack-edge"
npm run build -- --instance "$INST"
ls "$INST/dist/hosts"
```

For **each** host upload `$INST/dist/hosts/<host>/_c/consent.js` to its server as `https://<host>/_c/consent.js`. A file of another host will not work correctly. Headers: `Content-Type: text/javascript; charset=utf-8`, `Cache-Control: public, max-age=300`. On such a host the measurement server's cookies (`FPID`, `FPLC`, `_gtmeec`) are not removed after a refusal: only the Worker does that (path A).

```sh
curl -sS https://example.org/_c/consent.js | cmp - "$INST/dist/hosts/example.org/_c/consent.js" && echo ok
```

After **every** change to the instance: `check`, `build`, upload to all hosts, `cmp`, commit. Here `build` is the publication, so it (and `sync`) is what the [license](../README.md#license) limits.

`deploy` and `status` of `cookiestack-edge` refuse `"type": "files"` (`npm run trackstack -- publish` publishes the containers, builds the files and checks the hosts). `build` does not write `consent-lock.json`, so `check` **will not notice** a new host without a raised revision. Follow the rule in step 8 yourself. The same applies when moving from path B to A: the first `deploy` knows nothing about earlier publications.

## 4a. Path C: your own server with Docker

For a site that stands behind Caddy, nginx or another web server on a machine you control. You get what path A gives (the banner from your own domain, removal of the measurement server's cookies after a refusal, the [consent log](../cookiestack-edge/README.md#consent-log)), without Cloudflare. `gtmPath` is path A only.

Start from `examples/server` (step 2). In an instance made from `examples/client`, set `"hosting": { "type": "server" }` in `instance.json`, remove every `gtmPath` from the brand file and add `"consentLog": {}` if you want the log.

Moving from path A: while the old Worker still has routes for `/_c/*`, it can answer instead of your server and write choices to its own database. When the container runs, remove the routes in the Cloudflare dashboard (**Workers Routes** of the zone).

With Caddy and Docker on the server, one command of [StackPilot](https://github.com/jurczykpawel/stackpilot/blob/main/apps/sgtm/README.md#with-trackstack) publishes and then does the server work of this section: it copies and starts the container, sets up the Caddy route with the fallback copy and installs the measurement server. You go on with step 5. By hand:

```sh
cd "$KIT"
npm run trackstack -- publish --instance "$INST"
# or, the banner alone: (cd cookiestack-edge && npm run deploy -- --instance "$INST")
```

Both commands write `$INST/dist/server/` without a Cloudflare token. Commit `consent-lock.json` and `consent-texts.json` as in path A. `publish` exits with code 3 until your hosts answer with the new files. On first install and every update, copy only the two release files. A local test may have left a database in the same directory.

```sh
scp "$INST/dist/server/server.mjs" "$INST/dist/server/compose.yaml" you@server:consent/
ssh you@server 'cd consent && docker compose up -d --force-recreate'
```

The container listens on `127.0.0.1:8790` only. To change the port, set `PORT=…` in a `.env` file next to `compose.yaml`. A second instance on the same machine also needs its own `COMPOSE_PROJECT_NAME=…` there.

**Without Docker** (Node.js 26+), run these commands from the release directory on the server. The defaults are `HOST=127.0.0.1`, `PORT=8790` and `consent.db` next to `server.mjs`. Set `CONSENT_DB` to keep the log outside the release directory. For an existing installation, use the path to its existing database on every restart.

```sh
mkdir -p -m 700 "$HOME/consent-data"
CONSENT_DB="$HOME/consent-data/consent.db" node server.mjs
```

**Web server.** Pass `/_c/*` of every host to the container, keep the `Host` header and add the visitor's address as the last entry of `X-Forwarded-For`; the request limit of the log counts by it. Keep a copy of the host's banner file on the site (`npm run sync` in `cookiestack-edge`, or `dist/hosts/<host>/_c/consent.js` after `npm run build`) and serve it when the container does not answer. The choice itself works meanwhile. Its log entry waits only in the open page, so it can be lost.

Caddy (it keeps `Host` and sets `X-Forwarded-For` by itself; `/srv/shop` is the site, with the copy in `/srv/shop/_c/consent.js`):

```caddy
shop.example.org {
	root * /srv/shop
	handle /_c/* {
		reverse_proxy 127.0.0.1:8790
	}
	handle {
		file_server
	}
	handle_errors 502 503 504 {
		@copy path /_c/consent.js
		handle @copy {
			header Cache-Control "public, max-age=300"
			file_server {
				status 200
			}
		}
	}
}
```

nginx, inside the `server` block of the host:

```nginx
location /_c/ {
    proxy_pass http://127.0.0.1:8790;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
location = /_c/consent.js {
    proxy_pass http://127.0.0.1:8790;
    proxy_set_header Host $host;
    error_page 502 503 504 = @consent_copy;
}
location @consent_copy {
    root /srv/shop;
    add_header Cache-Control "public, max-age=300";
    try_files /_c/consent.js =502;
}
```

When Cloudflare or another proxy stands before your web server, set `CLIENT_IP_HEADER=cf-connecting-ip` (or that proxy's header) in `.env`; otherwise all visitors behind it share one limit. Set it only when your server accepts traffic from that proxy alone, because anyone else can write the header themselves.

Behind Cloudflare, the zone setting **Browser Cache TTL** can make browsers keep the banner longer than the five minutes it asks for. Choose "Respect Existing Headers" to have changes reach returning visitors sooner.

**After every change** to the instance, run `check` and `publish` (or `deploy`). Copy only `server.mjs` and `compose.yaml` as above, refresh the fallback copy on each site and run `docker compose up -d --force-recreate` (or restart Node with the same `CONSENT_DB`). Then run `status` and commit. The Docker log database stays in its volume. `docker compose down -v` deletes it.

**Backup and restore with Docker.** Keep the backup private. Run the following in the directory with `compose.yaml`. Each command restarts the service even if copying fails.

```sh
(
  trap 'docker compose start || exit 1' EXIT
  docker compose stop && docker compose cp consent:/home/node/consent.db ./consent-backup.db
)
```

Restore only when you mean to replace the current log with the backup. It also brings back people erased after the backup was made, so erase them again.

```sh
(
  trap 'docker compose start || exit 1' EXIT
  docker compose stop &&
    docker compose run --rm --no-deps -v "$PWD:/backup:ro" consent cp /backup/consent-backup.db /home/node/consent.db
)
```

**A person asks for their data or its removal.** Replace `<consentId>` with their choice number (the ID in their consent cookie). From module 0.6.0, the cookie settings show this number when the log is on, and refusals that took nothing back have no entry. Older modules with logging also record a repeated refusal after a revision change. Run the requested command on the server in the release directory.

```sh
docker compose exec consent node server.mjs decisions '<consentId>'   # JSON, first choice first, then by receipt time
docker compose exec consent node server.mjs erase '<consentId>'       # removes, reads again, says how many
```

Without Docker, use the same database path as the running server.

```sh
CONSENT_DB="$HOME/consent-data/consent.db" node server.mjs decisions '<consentId>'
CONSENT_DB="$HOME/consent-data/consent.db" node server.mjs erase '<consentId>'
```

## 5. Adding it to the page

On every host, as high in `<head>` as possible (no `defer`, no `async`):

```html
<script src="/_c/consent.js"></script>
```

- Remove old GTM snippets (also `<noscript>`), `gtag.js`, Meta and TikTok Pixel and the previous cookie banner. Otherwise they run without consent or twice.
- In the footer: `<a href="#cookie-preferences" data-cc="show-preferences">Cookie settings</a>`.
- Appearance (optional): a block with CSS written as a JSON string, using the `--cc-…` variables of vanilla-cookieconsent:

  ```html
  <script type="application/json" id="visitor-prefs-styles">"#cc-main { --cc-btn-primary-bg: #225848; --cc-btn-primary-border-color: #225848; }"</script>
  ```

  With a dark background set on `#cc-main`, also set `--cc-footer-bg`, `--cc-footer-color` and `--cc-footer-border-color` there. The library sets their defaults on `:root`, so without these three the strip with the policy link stays light.

- Another language or policy on one page: before the script add `<script type="application/json" id="visitor-prefs-config">{"lang":"en"}</script>` (only `lang` and `policyHref` count). The module follows the page, not the browser. For one page that should speak the visitor's language, write the value before the module loads: `<script type="application/json" id="visitor-prefs-config">{}</script><script>document.getElementById('visitor-prefs-config').textContent = JSON.stringify({ lang: /^pl\b/i.test(navigator.language) ? 'pl' : 'en' })</script>`.
- The file works only on the hosts of its group. To preview it on localhost add `?consent-preview` to the address, also when you reload. The preview has its own cookie (`<name>_preview`), no copy in `localStorage`, no Umami, and a stand-in container `GTM-PREVIEW` instead of yours: after consent Google answers it with an error, which is expected. Check your own container on the real host (step 6).
- **CSP** (only if the page has one): `script-src`, `connect-src`, `img-src`: `https://www.googletagmanager.com`; the measurement server in `connect-src`, `img-src`, `frame-src`; GA4 without a server: `https://*.google-analytics.com` (`connect-src`, `img-src`) and `https://*.analytics.google.com` (`connect-src`); Meta: `https://connect.facebook.net` and `https://capi-automation.s3.us-east-2.amazonaws.com` (`script-src`), `https://www.facebook.com` (`connect-src`, `img-src`); Umami: its address (`script-src`, `connect-src`); `gtmPath`: `'self'`; `consentLog`: `'self'` in `connect-src` (the module adds it to its CSP only with `gtmPath`); `style-src` must allow `'unsafe-inline'` (the banner inserts its CSS). Custom HTML tags in GTM also need hashes in `script-src`: [site-consent](../packages/site-consent/README.md).

## 6. Checking in the browser

A normal browser, private window, developer tools → Network, "Preserve log". Look for `googletagmanager`, `GTM-`, `google-analytics`, `facebook` and the measurement server host. (An automated browser shows the banner only when `navigator.webdriver` is `false`; in a test set it before the page loads.)

1. Open the site: the banner shows, **0** requests from that list (Umami may appear).
2. Reject all: still 0. Reload: no banner, still 0.
3. Close the private window and open a new one (deleting the cookie is not enough, the decision has a copy in `localStorage`). Accept all: the `GTM-…` container loads **once**.
4. In the same window open the shop: no banner, the container loads once.
5. Footer link → reject: the page reloads, 0 requests from the list, also on the site after coming from the shop.

6. With `consentLog`: accept, then read that choice back. The cookie settings show its number. A first refusal has no entry, and an entry can be missing after an outage. Then on your own server: `docker compose exec consent node server.mjs decisions '<consentId>'` ([path C](#4a-path-c-your-own-server-with-docker)); on Cloudflare: [Consent log](../cookiestack-edge/README.md#consent-log).

The console must not show `[visitor-prefs] not started`.

## 7. Tracking: tags in the containers

Optional: GA4 and Meta tags generated from `tracking` (needs `meta_pixel_id`; fields and the server container: [GTM templates](gtm-templates.md)). Give the command a Google service account key with access to your GTM account: either `GTM_SA_KEY` (the key JSON) or `GTM_SA_BW_ENTRY` (the Vaultwarden/Bitwarden entry holding it). One of the two must be set. For a server container the Conversions API token is read with the Bitwarden CLI `bw` from the entry named in `capi_token_entry`, so `bw` must be installed and unlocked.

```sh
cd "$KIT"
export GTM_SA_KEY="$(cat /path/to/key.json)"
BRAND=example  # replace with your source_brand
npm run gtm -- plan "$BRAND" --instance "$INST"              # read only; exit code 2 = differences
npm run gtm -- apply "$BRAND" --instance "$INST"             # into a separate GTM workspace
npm run gtm -- apply "$BRAND" --instance "$INST" --publish   # after checking in GTM preview
```

## 8. Changes after launch

Always: edit the brand file → `check` → publish (A: `deploy`, commit, `status`; B: `build`, upload; C: `publish`, copy the two files, restart, `status`, commit).

- **Text or link:** just publish. Visitors are not asked again; if they should be, raise `revision`. On path A `sync` refreshes the fallback copy at the next publication of the site.
- **New tool or container:** first the site with the new CSP (A: `sync`), then publish the settings. Removal: the other way round. Changing the set of `tools` asks again by itself.
- **New site or host** (also merging groups): add the host to `sites` and **raise `revision`**. `revision` only goes up, counted across all groups of the brand, and a new site always gets a new one: the highest so far + 1. That way someone who skipped the question, or agreed to an earlier set of sites, is asked on the new one. Then publish and do step 5 on the new host.
- **Rollback:** restore the previous brand file from git, but keep the highest `revision` and the current `consent-lock.json`; publish. The whole Worker back (A): `npx wrangler rollback --name <worker>`. Switching off: remove the `<script>` from the sites, then `npx wrangler delete --name <worker>`.
- **Checking the copy offline:** `npm run status -- --instance "$INST" --host <host> --copies <site repo or file>`.

How it works and all the `check` rules: [cookiestack-edge/README.md](../cookiestack-edge/README.md).
