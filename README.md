# testthrough

Claude Code maps a web app's UI from its code, clicks through every flow in a real browser, and reports what is broken in the UI and the API, with coverage against the map.

| Folder | What it is |
|---|---|
| [server/](server/) | Sign-up page and API key service (Node, built-in SQLite, no dependencies). Issues, checks and rotates keys; counts runs per month. |
| [cli/](cli/) | The `testthrough` npm package. Runs the user's own Claude Code headless: one session maps the app, then batches of browser sessions test it. |
| [examples/buggy-app/](examples/buggy-app/) | A small app with 3 planted bugs, for trying the CLI. |

## How a run works

```
map      1 Claude Code session, no browser
         small repo (≤ 2500 files): Read / Glob / Grep
         large repo: the Plumbline code graph (mcp__plumbline__*), checked against local files
         → .testthrough/flowmap.json: pages → elements → handler → API call → backend line, grouped into flows

test     flows split into batches (8 per session, 5 with Plumbline), --parallel sessions at once
         each session: its own headless browser (Playwright MCP) + read access to the code (+ Plumbline)
         every mapped element is clicked at least once

report   batches merged, issues de-duplicated by their evidence (request + status, or error text)
         coverage = mapped elements exercised / mapped elements
         → .testthrough/report.md, report.json, artifacts/ (screenshots)
```

## The two test repositories

| | Small: map with local search | Large: map through Plumbline |
|---|---|---|
| Repo | [usememos/memos](https://github.com/usememos/memos) | [actualbudget/actual](https://github.com/actualbudget/actual) |
| Files | 1,519 | 4,825 (under the 5,000 index limit) |
| Stack | Go backend + React/Vite frontend, SQLite built in | Yarn monorepo: React UI, `loot-core` engine, Express `sync-server` |
| Why | Real product (65k stars), many flows (sign-up, memos, tags, comments, reactions, settings, tokens, webhooks), no database to set up | The UI calls the engine through string-named messages (`send('transaction-update')`), not imports, so Grep can't easily follow a button to the code it runs. The graph can. |
| Run the app | Backend with Go, frontend with `pnpm dev` in `web/` (see the repo's docs); point testthrough at the frontend URL with `--url` | `corepack enable && yarn install && yarn start:browser` (runs fully in the browser, no server needed) |
| testthrough | `npx testthrough run --url <frontend-url>` | Index it on bytebell.ai, then `PLUMBLINE_MCP_URL=… PLUMBLINE_TOKEN=… PLUMBLINE_REPO=actual npx testthrough run` |

## Run locally

```sh
npm run server                                   # http://localhost:8787 (sign-up page)
cd examples/buggy-app
node ../../cli/bin/testthrough.js login <key>
node ../../cli/bin/testthrough.js run --headed
```

Server env: `PORT` (8787), `TESTTHROUGH_DB` (server/data/testthrough.db), `TESTTHROUGH_MONTHLY_RUNS` (50).
CLI env: `TESTTHROUGH_API_URL` (where the server is deployed), `TESTTHROUGH_API_KEY`, `PLUMBLINE_MCP_URL`, `PLUMBLINE_TOKEN`, `PLUMBLINE_REPO`.

## Server API

| Route | Auth | |
|---|---|---|
| `POST /api/register` `{email}` | none | returns `{apiKey}`, shown once; only its SHA-256 is stored |
| `GET /api/me` | Bearer key | account and runs left |
| `POST /api/keys/rotate` | Bearer key | revokes this key, returns a new one |
| `POST /api/runs` `{repo}` | Bearer key | starts a run, enforces the monthly limit |
| `POST /api/runs/:id/finish` | Bearer key | records mode, flows, issues, coverage, cost |
| `GET /api/runs` | Bearer key | last 50 runs |
