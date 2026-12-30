# Changelog

Changes of the consent module are listed in [packages/site-consent/README.md](packages/site-consent/README.md).

## 1.2.0

- **Consent module 0.6.0:** the consent log holds consents and their withdrawals, not first or repeated refusals. The browser keeps no queue: an entry that could not be sent waits only in the open page, so during an outage a single consent or withdrawal can have no entry, while the choice itself works. The settings show the choice number. The route answers a first refusal from an older module with 204 and stores nothing. To use it, set `"moduleVersion": "0.6.0"` in `instance.json` and publish.
- **An example for your own server:** `examples/server` is a complete instance for `"hosting": { "type": "server" }` with a consent log, a measurement server and containers made by `publish`.
- **Consent log by hand:** the instructions create the D1 database in the EU jurisdiction, as `publish` does.
- **A guide to the consent log for site owners:** [text for the privacy policy](docs/consent-log-policy.md) in English and Polish, and the commands that answer a visitor's request to see or delete their entries.

## 1.1.1

- **Consent module 0.5.1:** sign-in parameters in the page address are kept out of what Umami (2.18 or newer) sends, GTM waits until the application has removed them, and tags read the previous page's address without them.
- **`publish` on Cloudflare:** a host that has already handed out the new banner is no longer reported as `DIFFERENT`, with exit code 1, because another location still had the previous one.

## 1.1.0

- **Your own server:** `"hosting": { "type": "server" }` gives what Cloudflare gives without it: `publish` writes `dist/server/` with one `server.mjs` and a `compose.yaml`, which serve the banner, expire the measurement server's cookies after a refusal and keep the consent log in SQLite. One person is read and erased with `node server.mjs decisions|erase <consentId>`.

## 1.0.0

First public version.

- **One command:** `npm run trackstack -- check|plan|publish|status --instance <directory>` publishes the consent banner and the Tag Manager containers from one directory of JSON files. It lists what is missing before it writes and says afterwards what is left to do by hand.
- **Consent module 0.5.0:** banner in English, Polish or your own texts, Consent Mode v2, nothing optional loads before consent.
- **Delivery:** a Cloudflare Worker on the site's own domain, or plain files for any web server. A second Worker can serve GTM from your domain.
- **Tag Manager templates:** `plan` and `apply` for web and server containers with GA4 and Meta.
- **Consent log (early, off by default):** choices in a D1 database in your own Cloudflare account, for all consent groups or chosen ones, with deletion by date.
- **Containers and GA4 made for you:** write `"new"` as a container id or GA4 measurement id and `trackstack publish` makes what is missing, writes the ids into the brand file and publishes; a second run makes nothing. `check` and `plan` show it beforehand, and `trackstack server-config` prints the configuration for a new measurement server.
- **One Meta key for the pixel:** `"meta_pixel_id": "new"` makes the pixel once, under the name `TrackStack <domain>`, after `plan` has shown the pixels the ad account already has. After publishing, a pixel the key cannot use is listed as left to do by hand, with the step to take in Meta; it stops nothing.
- **For a script that sets up the measurement server:** `server-config --json` adds the addresses each server container has to answer on, and `publish` exits with 3 when everything is published and only a measurement server does not answer.
- **Double counting is named:** after publishing, a tag in the server container that also forwards to Google Analytics is listed as left to do by hand.
- **For AI agents:** a skill in `skills/trackstack/` with the order of work, the need for the client's approval, ready examples and what to do when `publish` refuses; JSON Schemas of `instance.json` and the brand files in `schema/`, generated from the code with `npm run schema`, with a description of every field.
- **For the panel:** the route check of a publication, whether each host is answered by the Worker, and the checks of the measurement server and of Google tags made elsewhere are part of `trackstack/operations`.
- **Free version and license:** one consent group and one registrable domain are free; more needs a license. What is already published keeps working.
