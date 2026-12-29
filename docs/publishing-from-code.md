# Publishing from code (`operations.ts`)

`import { publish } from 'trackstack/operations'` (run it with `tsx`) is one publication of an instance directory, for a panel, scripts and agents. It also exports the schemas `brandFile`, `instanceFile`, `Tracking` and the types `Instance`, `Api`.

| Function | Result |
|---|---|
| `check(dir, { sameMeaning? })` | `problems` and `warnings` as data |
| `plan(dir, targets)` | what each container would change, by name (never values) |
| `publish(dir, targets, { author, sameMeaning?, resume?, onStep? })` | banner, web containers, server containers; banner last when a tool is taken away |
| `status(dir, targets)` | whether hosts and containers match the last finished publication, and whether the draft differs from it |
| `history(dir)`, `preview(dir, host)` | the publications; the banner file of the draft, without writing anything |

`publish` refuses a brand file that still says `"new"` before its first step and names the field; the `trackstack publish` command is what makes containers and GA4 properties.

With `hosting.type: "files"` only the containers are published; the banner files are built and uploaded by hand.

With `hosting.type: "server"` the banner step writes `dist/server/` into the instance directory (live targets only; `deployBanner` is not called), for you to copy and start. `decisionsOf` and `eraseDecisions` refuse: the log is on that server, `node server.mjs decisions|erase <consentId>`.

`sameMeaning` accepts changed consent texts without asking visitors again, like `--same-meaning` of `cookiestack-edge`; the publication remembers it for a resume.

`targets` supplies `gtm` (an `Api`), `secret(entry)`, `deployBanner(config)` and `fetch`, so a simulator or a test can stand in for the real accounts.

Each publication is saved as `publications/NNNN.json` (the files, author, time, every step and its state) before and after each step. A failed step stops it; `resume: <number>` finishes the latest one from its saved files, in the same GTM workspace. Tags and triggers TrackStack made earlier and no longer makes are removed; those made by others stay. One publication of an instance runs at a time.
