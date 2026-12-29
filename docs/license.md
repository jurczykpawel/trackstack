# How the license limit works

What is free and what needs a license: [License](../README.md#license).

- Checked before a publication starts: `publish()` to real accounts, `npm run trackstack -- publish` (not with `--resume`, except for the files it builds with `hosting.type: "files"`), `npm run deploy` of both Workers, `npm run gtm -- apply … --publish` (domains only) and, for `hosting.type: "files"`, `build` and `sync`. `check`, `plan`, `status`, `discover`, `apply` without `--publish`, `build` for Cloudflare and the simulator are free.
- What is already published keeps working and can be updated, also after the license ends or is refunded. The banner and the Workers never ask for a license.
- `published.json` in `$XDG_CONFIG_HOME/trackstack` (else `~/.config/trackstack`) records what each instance directory published. The directory's `consent-lock.json` and finished live `publications/` prove it on another computer; a rehearsal in the simulator marks its new entries of `consent-lock.json` (`rehearsal: true`), and those prove nothing. A deleted directory frees its place. With `hosting.type: "files"` `build` writes no `consent-lock.json`, and no `consent-lock.json` names a domain that is only in `tracking` or `moduleOnlyHosts`. In both cases copy `published.json` to the other computer too: its entries go by directory path, yet the domains and groups they list still count as published.
- The license server is asked only when a publication is over the free limit and adds something. A confirmed license then works for 7 days without the server.
