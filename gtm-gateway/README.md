# gtm-gateway

A Cloudflare Worker that serves the Google tag gateway path on your own domains (the manual gateway setup).

## Why

It loads GTM from your domain without Cloudflare adding anything to your pages before consent. Cloudflare's managed Google tag gateway has no setting that turns off only its script injection, so this Worker takes over the path and the managed gateway is switched off.

## How it works

Paths come from the instance (`sites[].gtmPath` and `gtmId`, format: `../cookiestack-edge/README.md`). A path covers the zone's apex and all its subdomains. Each path has one origin, `<container id>.fps.goog`: if the apex host has a `gtmId` without its own `gtmPath`, its container is the origin; otherwise the container configured with the path. Other containers are selected by the query (`?id=`). Example, from `../examples/client/`:

| Zone (apex and subdomains) | Path | Google origin |
|---|---|---|
| `example.org` | `/x1y2/*` | `gtm-aaa111.fps.goog` |

For a gateway path the Worker:

- forwards the request to the Google origin over HTTPS with the same path, query, method and body;
- adds `X-Forwarded-Country` and `X-Forwarded-Region` (from `request.cf`) and appends the client IP (`CF-Connecting-IP`) to `X-Forwarded-For`; removes geolocation headers sent by the client;
- forwards only Google measurement cookies (`_ga*`, `_gid`, `_gcl_*`, `_gac_*`, `FP` + capital letter);
- removes `Authorization`, `Proxy-Authorization` and `Cf-Access-*`;
- does not use the cache, and passes redirects to the browser;
- adds `x-tsa-gtg: worker` to the response, which shows that the Worker answered;
- logs nothing (`observability` and `logpush` off, no `console.log`).

Other requests caught by the route (for example `/x1y2-something`) go unchanged to the origin (`fetch(request)`). An unhandled exception also passes the request to the origin (`passThroughOnException`).

### Sources

- [Google: manual gateway setup](https://developers.google.com/tag-platform/tag-manager/gateway/setup-guide?setup=manual), sections "Cloudflare" and "Other": origin `<tag>.fps.goog`, `Host` header, query and cookies, `X-Forwarded-Country` + `X-Forwarded-Region` or `X-Forwarded-CountryRegion`, IP in `X-Forwarded-For`, the `healthy` and `?validate_geo=healthy` tests.
- Cloudflare: [`cache: 'no-store'`](https://developers.cloudflare.com/workers/configuration/compatibility-flags/), [`passThroughOnException`](https://developers.cloudflare.com/workers/runtime-apis/context/).

Deliberate differences from Google's guide:

- Google says to forward all cookies. Sites often keep logins and carts on the same domain, so only measurement cookies are forwarded. A new Google cookie with another name has to be added to `src/config.ts`.
- The Cloudflare example also sends `X-Forwarded-Geolocation` (city, coordinates). This Worker does not: the "Other" guide requires only country and region.
- The Cloudflare example targets the generic `fps.goog` with an `X-Gtg-Tag-Id` header. This Worker uses the container's own host ("Other"), so that header is not needed.

## Routes and limits

For each path the routes are `<zone>/<path>*` and `*.<zone>/<path>*` (for the example: `example.org/x1y2*`, `*.example.org/x1y2*`). The Worker is named `gtm-gateway` and has no `workers.dev` address or previews.

- Free plan: [100,000 Workers requests a day per account](https://developers.cloudflare.com/workers/platform/limits/), shared by all Workers, reset at midnight UTC.
- Routes are **fail open**: past the limit Cloudflare skips the Worker. Without the managed gateway the path then reaches the site's origin (usually 404; some sites answer 200 with the home page), and the page loads GTM from `googletagmanager.com` if it has that fallback (`site-consent` does).
- `wrangler deploy` recreates routes as fail closed and has no setting for it. `npm run deploy` therefore runs `../cookiestack-edge/scripts/fail-open.mjs` right after deploying (API field `request_limit_fail_open`, not in Cloudflare's documentation). **Do not deploy with `wrangler deploy` alone.**
- A host that has a [more specific route](https://developers.cloudflare.com/workers/configuration/routing/routes/) to another Worker (such as `sub.example.org/*`) is served by that Worker and has no gateway path.

## Deploy

```bash
export CLOUDFLARE_API_TOKEN=…   # never write it to a file
(cd .. && npm ci) && npm ci && npm test && npm run typecheck
npm run deploy -- --instance <instance directory>
```

The token needs Workers Scripts: Edit on the account, plus Workers Routes: Edit and Zone: Read on every zone with a gateway path. `npm run build` only writes the Worker and `wrangler.jsonc` to `<instance>/dist/gtm-gateway/` (the account comes from `instance.json`); `npm run dev` runs it locally against the real Google origins.

## Checking it

```bash
for u in "https://example.org/x1y2/?id=GTM-AAA111"; do
  base=${u%%\?*}
  curl -sS --compressed -D - -o gtg.js "$u" | grep -i -E '^(HTTP|content-type|x-tsa-gtg|location)'
  grep -o "${u##*=}" gtg.js | head -1
  curl -sS "${base}healthy"; echo
  curl -sS "${base}?validate_geo=healthy"; echo
done
```

Expected: 200, `application/javascript`, the right id in the body, `ok` twice and `x-tsa-gtg: worker`. A working path without that header means something else answers, typically the managed gateway.

Google sometimes answers `?id=` with a 302 to `www.googletagmanager.com/gtm.js` (also without the Worker); a retry returns 200.

## Undoing it

1. If the path must keep working, first switch the managed gateway back on in Cloudflare (Tag management → Google tag gateway, per domain). Its script injection comes back with it.
2. Delete the Worker with its routes: `npx wrangler delete --name gtm-gateway` (same token). Routes only: dashboard → zone → Workers Routes.

Previous code version: `npx wrangler rollback --name gtm-gateway`.
