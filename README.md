# testthrough

**Claude · Submission for Fable 5.2 Demo Day**

testthrough reads a web app's code first, then tests its UI. Claude Code maps every page, button and form from the source, follows each one down to the API route and database call behind it, and only then opens a real browser to click through every flow. When something breaks, it walks back down that map and names the file and line that caused it.

```
code ──► map of every element ──► real browser clicks every one ──► failure ──► back to the code: why, and where (file:line)
```

It runs on **your own Claude Code**, on your machine, against your local build. Nothing about your code leaves your computer except what Claude Code itself sends.

**Contents:** [Quick start](#quick-start) · [The problem](#the-problem-ui-testing-still-eats-developer-time) · [How it is different](#how-testthrough-is-different-code-first-then-the-ui) · [The words it uses](#the-words-testthrough-uses) · [Commands and options](#commands-and-options) · [The dashboard](#the-dashboard) · [ByteBell MCP](#the-bytebell-mcp-plumbline-code-graph) · [Many repositories](#across-many-repositories-the-coordinated-ui-change) · [How a run works](#how-a-run-works) · [Safety](#safety) · [Troubleshooting](#troubleshooting)

---

## Quick start

You need **Node 22.5 or newer** and **Claude Code**, signed in once:

```sh
npm install -g @anthropic-ai/claude-code && claude    # sign in, then exit
```

### Try it on the demo app (3 planted bugs)

```sh
git clone https://github.com/ByteBell/auttons && cd auttons
npm run server                                   # sign-up page at http://localhost:8787, get an API key there
cd examples/buggy-app
node ../../cli/bin/testthrough.js login <key>    # saves the key in ~/.testthrough
node ../../cli/bin/testthrough.js run --headed   # watch Chrome find the bugs; the dashboard opens at http://localhost:4800
node ../../cli/bin/testthrough.js trace --failed # why and where each one breaks
```

The three planted bugs: `GET /api/todos` returns 500 and the list crashes, the "Clear completed" button has no handler, and the "About" link is a 404.

### Use it on your own app

```sh
cd your-app
npm install -D testthrough
npx testthrough login tt_live_...
npx testthrough dashboard            # http://localhost:4800, then follow the four steps below
```

1. **Servers** view: press *Find the servers in the code*. Read what each server runs, then press *Start*.
2. **Data** view: press *Read the schema from the code*, then *Add dummy data*. This also makes the test account the tests sign in with.
3. Run `npx testthrough run`, and watch it on the **Traces** and **Live activity** views.
4. Press *Test this element* on anything that failed to see why and where.

Everything has a command line twin (`servers`, `data --seed`, `run`, `trace`), so it works in CI too.

---

## The problem: UI testing still eats developer time

Coding agents now write a lot of the code. Checking that the UI actually works is still mostly done by people.

| What the data says | Source |
|---|---|
| **72%** of IT professionals name manual testing as the most time-consuming part of testing. | [Perforce survey via DevOps.com](https://devops.com/?p=134326) |
| About **60%** of tests are still manual and **40%** automated. | [TestRail 2023 Software Testing and Quality Report](https://content.testrail.com/hubfs/Downloadables/TestRail-2023-Software-Testing-and-Quality-Report.pdf) |
| **56%** of developers run into flaky tests monthly, weekly or daily. UI tests are a large share of them. | [Parry et al., survey on test flakiness](https://ar5iv.labs.arxiv.org/html/2203.00483); [Empirical analysis of UI-based flaky tests](https://ar5iv.labs.arxiv.org/html/2103.02669) |
| **Two thirds** of developers say AI output is "almost right, but not quite", and **45%** say debugging AI code takes longer than they expected. Only **33%** trust its accuracy. | [Stack Overflow 2025 Developer Survey, via VentureBeat](https://venturebeat.com/ai/stack-overflow-data-reveals-the-hidden-productivity-tax-of-almost-right-ai-code) |
| **38%** of developers say AI code takes longer to verify than human code. **53%** now spend more time reviewing code than writing it, up from 18% before AI tools. Fewer than half always check AI code before committing. | [Sonar State of Code, via The Register](https://www.theregister.com/2026/01/09/devs_ai_code/) and [ITPro](https://www.itpro.com/software/development/software-developers-not-checking-ai-generated-code-verification-debt) |
| In a randomized trial, experienced developers took **19% longer** with AI tools, though they believed they were 20% faster. | [METR, July 2025](https://metr.org/blog/2025-07-10-early-2025-ai-experienced-os-dev-study/) |
| Poor software quality cost the US at least **$2.41 trillion** in 2022. | [CISQ, The Cost of Poor Software Quality in the US (2022)](https://www.it-cisq.org/the-cost-of-poor-quality-software-in-the-us-a-2022-report/) |

Writing code got faster. Checking it did not, so the bottleneck moved to verification. In a web app, the most expensive part of verification is opening the UI and clicking through it.

## Why coding agents don't solve this on their own

A coding agent such as Claude Code, Cursor or Copilot edits code and runs tests. Out of the box it does not:

- **open the app and use it.** It reports "done" from the diff and the unit tests, not from what a user sees. You can attach a browser tool, but then it only clicks what you tell it to.
- **know what there is to test.** No agent keeps a list of every page, button and form in the app, so nobody can say what was left untested.
- **connect a broken click to a line of code.** A browser agent sees a dead button. It cannot see the handler, the API route or the query behind it.
- **keep track across runs.** A bug found today has no stable ID tomorrow, and a re-test does not replay the exact steps that broke it.
- **set up the app first.** Which servers, ports, database and test account the UI needs are left to the developer.

Browser agents and screen-driven testers have the opposite problem: they start from the screen. They only find what is visible, wander, and stop at the symptom.

## How testthrough is different: code first, then the UI

| | Browser or screen agent | Coding agent | **testthrough** |
|---|---|---|---|
| Starts from | the rendered page | the diff | **the source code** |
| Knows every element to test | no, only what it sees | no | **yes: a map built from the code, each element with a test ID** |
| Uses the real UI | yes | no (by default) | **yes: a real browser, every element at least once** |
| Coverage | none | line coverage of unit tests | **mapped elements exercised / mapped elements** |
| When a click fails | "button does nothing" | n/a | **the hop that broke (UI → handler → client → route → server → store) and its file:line** |
| Starts the app's servers | no | no | **yes: found in the code, ports picked, started from the dashboard** |
| Test data | whatever is there | n/a | **schema read from the code, seeded through the app's own API** |
| Same bug across runs | no | no | **stable BUG-n IDs, replayed exactly on re-test** |
| A flow that spans several repositories | sees only the screen | sees only its own checkout | **follows the call into the repository that serves it, through the ByteBell graph** |

Reading the code first gives the browser session a checklist. It knows that the Settings page has a "Save" button, that it should call `PATCH /api/v1/users/{id}`, and that the request is served at `server/router/user.go:212`. So a dead button is not just "nothing happened". It is "no request left the page; the handler at `AccountForm.tsx:41` never calls the client".

---

## The words testthrough uses

| You will see | What it means |
|---|---|
| **Element**, **test** `T-12` | One interactive thing in the UI that the map found in the code: a button, link, input or form. Every element is one test and gets a stable test ID, `T-1`, `T-2`, and so on. A test keeps its ID across runs, so `T-12` today is `T-12` next week. |
| **Flow** `F03` | A user journey made of several elements, for example "sign up, then create a memo". Flows are what a full `run` tests. |
| **Bug** `BUG-7` | A problem found by a run or a trace. The same failing request or error keeps its ID across runs, retries and traces, so a bug found by `run` and confirmed by `trace` is one bug. |
| **Session 1, 2, 3** | One Claude Code session with its own browser, testing a group of flows (5 by default, `--batch-size`). Older logs call these `b1`, `b2`, `b3`. |
| **Trace 1, 2** | A session started by `trace` or *Test this element*: one element at a time, ending in why and where it fails. |
| **pass / fail / blocked / not run** | The element or flow worked; a bug was found on it; something before it stopped the test (for example no way to sign in); or nothing has tested it yet. |
| **Evidence** | What proves a bug: the request and its status (`POST /api/memo → 500`), or the console error text. |

All of these live in `.testthrough/` in your repository, which testthrough adds to `.gitignore`.

---

## Commands and options

```
testthrough <command> [options]
```

| Command | What it does |
|---|---|
| `login <api-key>` | Saves your API key in `~/.testthrough/credentials.json`. Get a key on the sign-up page. |
| `whoami` | Shows your account and how many runs are left this month. |
| `rotate-key` | Revokes this key and saves a new one. |
| `servers` | Reads the code and lists every server the app needs locally (frontend, backends, databases, queues), with the command that starts each one and the file:line where it found it. Picks free ports when the code's ports are taken. |
| `data` | Reads the database schema from the production code: every table and column, each with the file:line that defines it. Checks those lines really name them, compares with the local database, and shows the rows. |
| `map` | Builds only the flow map, `.testthrough/flowmap.json`. No browser. |
| `run` | Maps the app (or reuses the map), starts it, tests every flow in a real browser and writes the report. |
| `trace [names or test IDs…]` | Tests single elements, one at a time, and says **what happened**, **why** and **where** for each failure. No names means every button. |
| `dashboard` | Opens the live dashboard for this repository at `http://localhost:4800`. |
| `tokens` | Token breakdown of the last run, from its transcripts: reading code, browsing, and what the code graph saved. |

### Options for `run` and `map`

```
--url <url>            App URL. If it already answers, no server is started.
--start <cmd>          Command that starts the app (default: found in the code, then the dev/start script)
--headed               Show the browser windows
--browser <name>       chrome (default), firefox, webkit or msedge
--focus <text>         Areas to map and test first, e.g. "checkout and settings"
--reuse-map            Test from the last flowmap.json instead of mapping again
--only <ids>           Test only these flows, e.g. F03,F11 (implies --reuse-map)
--retry                Re-test the flows the last run did not run or found blocked, keep the rest
--batch-size <n>       Flows per Claude Code session (default 5; 4 with the ByteBell graph)
--parallel <n>         Browser sessions at once (default 1)
--model <name>         Claude model, e.g. opus or sonnet
--max-budget <usd>     Total Claude Code spend for the run, across all sessions
--allow-destructive    Allow in-app deletes on a non-local URL (always on for localhost)
--fail-on <level>      Exit 1 on a bug at this level or worse: critical (default), major, minor, never
--graph-only           Explore the code only through the ByteBell graph: no Read, Grep or Glob
--out <name>           Write this run to .testthrough/<name>/ (e.g. graph), to keep runs side by side
--no-dashboard         Do not start the live dashboard
--dry-run              Print the plan and the prompts, run nothing
```

### Options for `trace`

```
testthrough trace "Save" "Sign in"     elements whose label or id contains these words
testthrough trace T-12 T-40            these tests, by test ID
--ids <list>           Exact tests, by test ID or element id: T-12,T-40 or editor.save,auth.signin
--all                  Every element, not only buttons
--failed               Only elements that failed last time (and the bugs the last run reported)
--fresh-login          Sign in again instead of reusing the saved login
--headed               Show the Chrome window while it tests
--model <name>         Defaults to sonnet for traces
--max-budget <usd>     Spend limit for this trace
```

A bug the last run reported is **replayed with its exact steps first**, so a trace tests the same thing that broke, not a nearby variant.

### Options for `servers`, `data` and `dashboard`

```
testthrough servers --check    Show the servers and which are up, without reading the code again
testthrough data --check       Check the saved schema against the code and the database again
testthrough data --seed        Add dummy data through the app's own API, plus a test account
testthrough dashboard --port <n>   Dashboard port (default 4800). If the port is taken by another
                                   program, it says so instead of moving to a different port.
```

### Configuration

Settings can live in `testthrough.config.json` in your repository:

```json
{
  "url": "http://localhost:3001",
  "start": "npm run dev",
  "focus": "checkout and settings",
  "notes": "Anything the testers should know, e.g. the staging payment card",
  "credentials": { "email": "tester@example.com", "password": "..." },
  "plumbline": { "url": "https://kube.mcp.bytebell.ai/mcp", "repo": "your-repo" }
}
```

You rarely need one: servers, ports, start commands and the test account all come from reading the code (`servers`, `data --seed`).

| Environment variable | Used for |
|---|---|
| `TESTTHROUGH_API_KEY` | The API key, instead of `login` (use this in CI) |
| `TESTTHROUGH_API_URL` | A self-hosted key server |
| `TESTTHROUGH_LOGIN_EMAIL`, `TESTTHROUGH_LOGIN_PASSWORD` | A test account you made yourself, kept out of the repo |
| `PLUMBLINE_MCP_URL`, `PLUMBLINE_TOKEN`, `PLUMBLINE_REPO` | The ByteBell code graph, see below |

Key server: `PORT` (8787), `TESTTHROUGH_DB` (server/data/testthrough.db), `TESTTHROUGH_MONTHLY_RUNS` (50).

---

## The dashboard

`testthrough dashboard` (and every `run`) serves a local page at **<http://localhost:4800>**. It always uses that port, so a bookmark keeps working.

A **totals bar** on top shows the open bugs by severity, how many tests passed, failed or have not been tested yet, the share of the app that was tested, and the flow results.

| View | What you can do there |
|---|---|
| **Traces** (default) | Every test (`T-n`) of the map, grouped by page, with its path through the code: UI, handler, data hook, API client, wire, server, store. Filter by result, search by test ID, label or file. Pick one and press **Test this element**, or filter and press **Trace these**. While it runs, the **live run** shows every step (open page, click, type, check network) as it happens, and *Show the browser* opens the Chrome window it drives. A failure shows what happened, why, where (the hop that broke is marked), and a screenshot. Every bug links to its test, and **Replay** re-tests it with its exact steps. |
| **Live activity** | The full run as it happens: phase, each session and the flows it tests, every Claude Code tool call, cost against budget, and the app's server output. A run that stopped half way is marked as stopped. |
| **Servers** | The servers found in the code, which are up, what program holds a busy port, and **Start** / **Stop**. Each server shows what it runs, where, with which environment variables (names only), and where in the code that was found, before you start it. |
| **Data** | The schema from the production code, every table and column with the file:line that defines it and a ✓ when that line really names it. Whether the local database matches the code, and the rows themselves (passwords, hashes, tokens and keys hidden). **Add dummy data** shows every request it will send before it sends them. |

Runs written to different folders (`--out graph`) can be compared side by side with **Compare both**, for example a local-search map against a ByteBell graph map.

---

## The ByteBell MCP (Plumbline code graph)

### What it is

[ByteBell](https://bytebell.ai) indexes a repository into a **code graph** called Plumbline. Every file, function, import, API route and the links between them become nodes and edges, versioned per commit. ByteBell serves that graph over **MCP** (the Model Context Protocol), the standard way to give Claude Code new tools. Once connected, Claude Code can ask questions like "which files call this route", "what does this handler depend on" or "which module owns checkout", and get exact answers with file and line, instead of grepping through thousands of files.

### Why testthrough uses it

Mapping a UI means following every button down to the code it runs. In a small repository Read, Grep and Glob do that well. Past a few thousand files they start to miss things:

- the UI calls the backend through **string-named messages** (`send('transaction-update')`) instead of imports, so there is nothing to grep from the button to the handler;
- the same name means different things in different packages of a monorepo;
- the map session runs out of budget reading files before it has seen every page.

The graph follows those links directly. testthrough still **confirms every reference against your local files** before it writes it into the map, so the map is never only as good as the index.

| Repository size | How testthrough maps it |
|---|---|
| Up to 2,500 files | Local search: Read, Grep and Glob in your checkout. No setup. |
| Over 2,500 files | The ByteBell graph when it is configured, confirmed against local files. Without it, testthrough warns that local search will likely miss flows. |
| Any size, `--graph-only` | Only the graph: Read, Grep and Glob are turned off. Use it to measure what the graph alone finds. |
| **Over 10,000 files, or more than 5 repositories** | **The graph is required.** No session can read enough of the code to map it, and no single checkout holds all of it. See below. |

### Across many repositories: the coordinated UI change

In a real product, one button is rarely one repository. The **Save** button lives in the web app. It calls a backend-for-frontend, which calls an accounts service and a billing service. They share a component library and a generated API client, and a mobile app calls the same routes. That makes six or more repositories, owned by different teams, released on different days.

Now change one thing the UI depends on: rename a field, make a route paginated, add a required parameter, or change an event name. That change must land in every repository that touches it, in the right order:

- **Nobody sees the whole change.** Each pull request is reviewed in its own repository, and each one looks correct on its own. The break only appears when they meet in the running UI.
- **The links between repositories are not imports.** They are HTTP paths, gRPC methods, GraphQL fields, queue topics, string-named messages and versions of a shared package. Grep in one checkout cannot follow `fetch('/api/v2/invoices')` into a service that lives in another repository.
- **One repository is "done" while another is not.** The frontend ships against a field the backend has not deployed yet, or still reads one the backend has just removed. That is a blank table, a spinner that never stops, or a 400 the UI never handles. These are exactly the bugs testthrough reports.
- **Coding agents work one checkout at a time.** Claude Code, Cursor and Copilot see the folder they were opened in. Asked to change a route, they update the callers they can see and miss the ones in the other five repositories.

### How the ByteBell graph handles it

ByteBell indexes all of the repositories into **one graph**, so a link between repositories is an edge like any other:

1. **Frontend call → backend route, across repositories.** The map session runs `collateral_damage` with the `surfaces` lens on the frontend's API client. That pairs each call (`PATCH /api/v1/users/{id}`, an RPC name, a message name) with the route that serves it, whichever repository and language it is in. `cross_repo_lookup` finds a route or RPC name the lens missed.
2. **Each element's trace crosses repositories.** The trace `ui → handler → client → wire → server → store` can start in the web repository and end in a service repository's database call. A failing click is traced to the file:line where it breaks, even when that line is in another team's code.
3. **Every reference is checked before it is used.** Graph answers are treated as leads. Each `source`, `handler` and `backend` reference is confirmed against the verbatim lines (`the_receipts`), or a local read when the file is checked out, before it goes into the map. If they disagree, the local files win.
4. **The browser is the final check.** Once the map says which repositories a flow crosses, a real browser uses the flow end to end. A coordinated change that landed in four repositories but not the fifth shows up as a failing request with the backend line that rejected it.

So the graph tells Claude where to look across every repository, and testthrough checks both what the code says and what the UI does.

### Why Claude needs a verification layer past 10,000 files or 5 repositories

Claude Code is very good at reading code. It can only reason about the code it has read, and on a large system it cannot read all of it:

- **The code does not fit.** At a rough 1,500 to 3,000 tokens per source file, 10,000 files come to about 15 to 30 million tokens. Even the largest context windows hold around a million. A session therefore samples the code, and anything it did not open is a flow it will not map and a button it will not test.
- **Search gets noisy.** In a big monorepo, `grep save` returns thousands of hits. The session spends its budget reading the wrong files and still misses the handler wired up by a string name.
- **Repositories are invisible.** Past one checkout, Grep has nothing to search. With 5 or more repositories, most of a UI flow runs in code the session cannot see at all.
- **Guesses look like facts.** Without the code in front of it, a model fills the gap with a plausible file and line. In a test report, a wrong "where" is worse than none, because it sends a developer to the wrong team.

The ByteBell graph fixes the first three problems by answering structural questions directly ("who serves this route", "what calls this handler", "which module owns this page") without reading thousands of files. testthrough fixes the fourth by accepting no reference it has not confirmed against the actual lines, and no behavior it has not seen in the browser. `testthrough tokens` shows the difference on every run: the tokens spent understanding the code, and the tokens the graph saved.

testthrough switches to the graph at 2,500 files, where local search starts to miss flows. Past 10,000 files or 5 repositories, it is the only way the map can be complete.

### How to use it

1. **Index your repository** on [bytebell.ai](https://bytebell.ai) and note its name in the index (for example `actual`).
2. **Get an MCP token** from your ByteBell account.
3. **Run with three environment variables:**

   ```sh
   export PLUMBLINE_MCP_URL=https://kube.mcp.bytebell.ai/mcp
   export PLUMBLINE_TOKEN=...            # never put this in a file in the repo
   export PLUMBLINE_REPO=actual          # the repository's name in the index
   npx testthrough run
   ```

   The first line of the run says which way it maps: `Mapping with the Plumbline code graph (https://kube.mcp.bytebell.ai/mcp)`.

4. **Or start it from the dashboard:** on **Live activity**, press *Connect the ByteBell code graph*, paste the URL, token and repository name, set a budget, and press *Check token and start*. It runs a graph-only map into `.testthrough/graph/`, so afterwards **Compare both** shows what local search and the graph each found.

You can keep the URL and repository name in `testthrough.config.json` under `"plumbline"`; the token is only ever read from `PLUMBLINE_TOKEN`.

### What happens with the token

- Before any Claude spend, testthrough checks the graph answers (an MCP `initialize` call) and stops with a clear message if the token is refused or the server is unreachable.
- The token is sent only to the graph URL, as an `Authorization: Bearer` header, from the MCP config of each Claude Code session. Those config files are written owner-only and the dashboard never serves them.
- A token typed into the dashboard goes only to the local dashboard and the run it starts. It is not written to `testthrough.config.json` and not shown again.

### What Claude Code does with it

The map and test sessions get the graph's tools (named `mcp__plumbline__*`) next to the browser. In practice they list the repository's modules, find the files behind a page, follow a handler to the API route it calls and the server code that answers it, and read the exact lines. `testthrough tokens` reports how many tokens the graph saved compared with reading the files.

---

## How a run works

```
servers   1 Claude Code session, read-only (optional, also done during map)
          → .testthrough/servers.json: every process the UI needs, how to start it, where in the code it says so
          ports: keeps the code's port when free, otherwise picks the next free one and rewires everything that points at it

data      1 Claude Code session, read-only (optional)
          → .testthrough/schema.json: tables and columns with file:line, checked against the code and the SQLite file
          --seed: dummy rows and a test account, sent through the app's own API so its validation runs

map       1 Claude Code session, no browser
          small repo (≤ 2,500 files): Read / Glob / Grep
          large repo: the ByteBell code graph (mcp__plumbline__*), confirmed against local files
          → .testthrough/flowmap.json: pages → elements → handler → API call → backend line, grouped into flows,
            plus each element's trace: ui → handler → hook → client → wire → server → store

test      flows split into sessions of 5, --parallel sessions at once
          each session: its own headless browser (Playwright MCP) + read access to the code (+ the graph)
          every mapped element is used at least once, including unhappy paths (empty forms, bad input)
          after each flow: console and network log; any 4xx/5xx, uncaught error, dead button, 404 is a bug

report    sessions merged, bugs de-duplicated by their evidence (request + status, or error text), BUG-n assigned
          coverage = mapped elements exercised / mapped elements
          → .testthrough/report.md, report.json, artifacts/ (screenshots)

trace     one element at a time, from the saved map; a reported bug is replayed with its exact steps first
          on failure, walks the element's trace to the first hop that broke and names the line
          → .testthrough/trace-report.md, trace-results.json (newest result per element)
```

### Every bug, end to end

Each bug carries its `BUG-n`, the test it was found on (`T-n`), steps to reproduce, expected and actual, the evidence, a screenshot, and the frontend and backend file:line. In the dashboard every bug links to its test, and its test shows the path through the code with the broken hop marked.

---

## Safety

- Claude Code runs headless with `--permission-mode dontAsk`. It may read files and drive the browser. Bash, Write, Edit, web fetches and sub-agents are denied, so it cannot change your code or run commands.
- Server commands come only from the discovery file written by reading the code, never from a web request, and the dashboard shows each one before it starts. Nothing starts until you press *Start*.
- Dummy data goes only to a server on localhost, through the app's own API, never deletes, and stops at the first failed request.
- On localhost, in-app deletes are part of the test. It never makes real payments, sends real emails or deletes the signed-in account. On any other URL, deletes need `--allow-destructive`.
- Every button on the dashboard that starts something or spends money asks first and says what it will cost. Other websites cannot press them: they need a code only the dashboard page knows.
- The saved login (`auth-state.json`), the seeded test account (`test-account.json`) and the MCP configs are written owner-only and never served by the dashboard.
- Run it against local or staging builds only, never production.

---

## Troubleshooting

| What you see | What to do |
|---|---|
| A test ends **blocked** and mentions "Set up your instance" or a sign-in page | The app's database has no users. Open **Data**, press *Add dummy data*; it creates the test account the tests sign in with. |
| *Test this element* asks you to start servers | The backend (or another server the app needs) is down. Open **Servers** and press *Start* on it. The frontend is started for you. |
| "Port 4800 is taken by another program" | Something else holds the dashboard's port. Stop it, or pass `--port 4801`. |
| A server shows **port moved** | The code's port was taken (for example by Docker), so testthrough picked the next free one and pointed the frontend at it. The reason is shown on the server's card. |
| The Data view says the database differs from the code | Your local database is older or newer than the code: run the backend once so it migrates, then press *Read the code again*. |
| "Could not reach Plumbline" | Check `PLUMBLINE_MCP_URL` and your network. A 401 or 403 means the token is wrong or expired. |
| The header says a run is still going, but nothing moves | The run's process stopped. The dashboard marks it stopped within 5 seconds. Finish it with `testthrough run --retry`. |

---

## What is in this repository

| Folder | What it is |
|---|---|
| [cli/](cli/) | The `testthrough` npm package. Runs your own Claude Code headless: sessions map the app from its code, find its servers and database, test it in sessions with real browsers, and trace single elements. Includes the live dashboard. |
| [server/](server/) | Sign-up page and API key service (Node, built-in SQLite, no dependencies). Issues, checks and rotates keys; counts runs per month. |
| [examples/buggy-app/](examples/buggy-app/) | A small todo app with 3 planted bugs, for trying the CLI. |

## Tested on real repositories

| | Small: map with local search | Large: map through the ByteBell graph |
|---|---|---|
| Repo | [usememos/memos](https://github.com/usememos/memos) | [actualbudget/actual](https://github.com/actualbudget/actual) |
| Files | 1,519 | 4,825 (under the 5,000 index limit) |
| Stack | Go backend + React/Vite frontend, SQLite built in | Yarn monorepo: React UI, `loot-core` engine, Express `sync-server` |
| Why | Real product (65k stars), many flows (sign-up, memos, tags, comments, reactions, settings, tokens, webhooks), no database to set up | The UI calls the engine through string-named messages (`send('transaction-update')`), not imports, so Grep can't easily follow a button to the code it runs. The graph can. |
| Run the app | `testthrough servers` finds the Go backend and the Vite frontend and starts both from the dashboard | `corepack enable && yarn install && yarn start:browser` (runs fully in the browser) |
| testthrough | `npx testthrough run` | Index it on bytebell.ai, then `PLUMBLINE_MCP_URL=… PLUMBLINE_TOKEN=… PLUMBLINE_REPO=actual npx testthrough run` |

Large repositories are where reading the code first matters most: local search misses flows past a few thousand files, so testthrough switches to the ByteBell code graph and confirms every reference against the local files before writing it into the map.

## Key server API

| Route | Auth | |
|---|---|---|
| `POST /api/register` `{email}` | none | returns `{apiKey}`, shown once; only its SHA-256 is stored |
| `GET /api/me` | Bearer key | account and runs left |
| `POST /api/keys/rotate` | Bearer key | revokes this key, returns a new one |
| `POST /api/runs` `{repo}` | Bearer key | starts a run, enforces the monthly limit |
| `POST /api/runs/:id/finish` | Bearer key | records mode, flows, issues, coverage, cost |
| `GET /api/runs` | Bearer key | last 50 runs |

## Built with

- **Claude Code**, run headless, for every session: servers, data, map, test, trace and login
- **Playwright MCP** for the real browser
- **ByteBell Plumbline** code graph over MCP for large repositories
- Node.js with no runtime dependencies (built-in `node:sqlite` in the key server and for reading SQLite databases)
