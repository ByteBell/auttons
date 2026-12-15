# Auttons

**Know what every button does before you test it.**

Auttons reads your codebase and builds a map of every user action in your app. For each button, link and form, it records the handler that runs, the API call it makes and the backend code that answers. Then Claude Code opens a real browser, uses every element on the map, and when one fails, walks back down the map to say why it failed and which file and line broke.

It runs on your own Claude Code, on your machine, against your local build. There is no account and no API key. The command is `testthrough`.

---

## Why this exists

Writing a UI test is the easy part. Keeping it alive and finding out why it went red is where teams lose their weeks.

* Atlassian estimated in 2025 that flaky tests cost it about 150,000 developer hours a year. [1]
* In mabl's 2026 survey of 996 software professionals, 41% named test maintenance as their top testing pain point. [2]
* A 2025 Gradle report found engineers spend an average of 8.2 hours a week on CI test failures. [3]
* The TU Munich flaky test study found automatic reruns cost about $3 a month, while human investigation cost the same project about $2,558 a month. [4]
* Only 14% of teams have more than 80% end to end coverage, and in 1 out of 3 teams customers are the ones who report production bugs. [5]

AI coding makes this worse, not better. More code ships faster, and more of it is code no one on the team fully understands. In a SmartBear survey, 68% of testing leaders said they worry faster AI development will create testing bottlenecks. [6]

The root issue is simple. When a UI test fails, the answer usually lives in code the test never sees: the click handler, the API client, the backend route. Today a human connects those pieces by hand.

---

## What is wrong with the current tools

### Scripted frameworks (Playwright, Cypress, Selenium)

These are excellent runners, and Auttons drives its browser through Playwright. Their limits come from how they see your app.

* **They only see the DOM.** A test binds to selectors, labels and IDs. When a frontend team renames or moves an element, the test breaks even though the feature still works. [7]
* **Debugging stops at the browser.** The trace viewer shows the failing step and the network request. It does not show which handler fired or which backend function answered.
* **They cannot tell you what to test.** You decide which flows matter and write each one by hand. Nothing lists the buttons no test has ever touched.

### AI testing platforms (agent based and no code tools)

These tools drive a browser with an AI agent and write or repair tests for you.

* **Self healing can hide real bugs.** When a tool silently swaps a selector to make a test pass, it can pass over a genuine regression. One vendor's own analysis found selector problems explain only about 28% of test failures, so healing selectors alone misses most of the problem. [8]
* **Lock in.** Many platforms store tests in their own format or behind their own runner. Moving away means rewriting your suite. [8]
* **Cost grows with every run.** Pricing is usually per test step, per run or per agent action, so running tests on every pull request becomes a budget line. [9] Published 2026 pricing puts Momentic at $0.0125 per test step on its Scale plan, and the median managed QA Wolf contract at about $83,100 a year. [10]
* **The agent starts from zero each time.** It rediscovers your app by clicking through it, because it has no model of the code behind the screen.
* **Your code and data leave your network.** Most platforms are cloud only.

### Session replay testing (for example Meticulous)

These tools record real user sessions and replay them against each commit.

* **They need production or staging traffic.** You install a recording script, and recorded network data can contain user information.
* **Backend calls are mocked.** This keeps tests stable, but it means the tests check the frontend only. A broken API contract or backend change is out of scope. [11]

### Time travel debuggers (for example Replay.io)

These tools record a browser run so you can step back through it after a failure.

* **They work after the fact.** You need a failing run before they help, and they explain one recording, not the shape of your app.
* **They see runtime, not intent.** They can show where two runs diverged, but not which elements exist or which ones were never tested.

### Observability and full stack replay (Sentry, Multiplayer, Fullstory)

These tools link a click in production to a backend trace.

* **They need instrumentation in production** on both the frontend and the backend.
* **They describe what happened to a user.** They do not test your app before it ships.

---

## How Auttons is different

### 1. It reads your code first, not your screen

A Claude Code session reads the source and writes a map of the whole app (`.testthrough/flowmap.json`). Every element gets a trace down through the layers:

```
UI element  →  handler  →  state or data hook  →  API client call  →  route  →  backend handler  →  data access
```

Every hop points to a file and line that the session read. The map is saved and reused (`--reuse-map`), so later runs and single-element traces start from it instead of rediscovering the app.

### 2. Every element is tested, and you can see what was not

Each element on the map is a test with a stable ID (`T-1`, `T-2`, …). A run groups them into user flows and uses every one at least once in a real browser, including empty forms and bad input. Coverage is simple to read: elements used, out of elements on the map. Anything never reached is listed.

### 3. No silent healing

Claude Code runs with read-only access to your code. It can read files and drive the browser, and it is denied Bash, Write and Edit. It never changes your code to make a check pass. It reports what broke, with evidence, and leaves the fix to your team.

### 4. It explains failures down to the line

When an element fails, Auttons walks its trace from the top and stops at the first hop that broke. If no request left the page, the break is in the UI, handler or client. If the request failed, it is in the route, server or store. If the request worked but the page did not update, it is back in the UI state. Auttons reads the code at that hop and says, in plain words, why it fails and where (file:line), with a screenshot.

### 5. It sets up the app from the code

It finds every server the UI needs (frontend, backends, databases) and how to start each one, from the repository itself. It keeps the code's ports when they are free and picks free ones when they are not. It reads the database schema from the code and adds dummy data and a test account through the app's own API. Each fact cites the file and line it came from.

### 6. It scales past one repository

Past 2,500 files, the map is built through the ByteBell code graph (MCP). The graph pairs a frontend call with the backend route that serves it, even when that route lives in another repository or language. Every graph answer is confirmed against the real lines before it goes into the map.

### 7. It runs on your machine

No recording script in production, no user data, no account. It uses your own Claude Code, and nothing about your code leaves your computer except what Claude Code itself sends. Run it against local or staging builds, never production.

### 8. Its cost is visible and capped

Each run uses your Claude Code, so it costs model usage. `--max-budget` caps the spend across all sessions, and `testthrough tokens` shows where the tokens went: reading code, browsing, and what the code graph saved.

---

## Example

From the demo app in `examples/buggy-app`, which has three planted bugs. The wording of "what" and "why" comes from Claude and changes from run to run.

```
$ npx testthrough trace --failed

✗ Load todos  (/ · todos.load)  fail
    what:  The list stays empty and the console shows "data.map is not a function".
    why:   GET /api/todos always answers 500, and the handler calls .map on the error body without checking r.ok.
    where: server server.js:14

✗ Clear completed  (/ · todos.clear)  fail
    what:  Clicking it does nothing: no request, no console message, no change on the page.
    why:   The button is in the page, but no click handler is ever attached to #clear.
    where: ui public/index.html:8

✗ About  (* · nav.about)  fail
    what:  The link opens a page that says "Not found" (404).
    why:   The nav links to /about, but the server has no /about route.
    where: ui public/index.html:2

0 passed, 3 failed, 0 blocked, 0 not run.
Report: .testthrough/trace-report.md
```

---

## Quick start

```bash
# once: install Claude Code and sign in
npm install -g @anthropic-ai/claude-code && claude

# in your app's repository
npm install -D testthrough
npx testthrough servers        # every server the app needs, found in the code
npx testthrough data --seed    # the schema from the code, dummy data and a test account
npx testthrough run            # map the app, then test every flow in a real browser
npx testthrough trace --failed # why and where each failure breaks
npx testthrough dashboard      # the live dashboard at http://localhost:4800
```

---

## Comparison

| | Scripted frameworks | AI testing platforms | Session replay | Time travel debuggers | Auttons |
|---|---|---|---|---|---|
| Knows which API a button calls | At runtime only | At runtime only | Yes, recorded | At runtime only | Yes, from code |
| Knows the backend code behind it | No | No | No, mocked | No | Yes, file and line |
| Lists elements no test has touched | No | No | No | No | Yes |
| Explains why a test failed | Manual | Partial | Visual diff | Yes, per recording | Yes, down to the line |
| Works across repositories | No | No | No | No | Yes, through the ByteBell graph |
| Needs production traffic | No | No | Yes | No | No |
| Code or data leaves your network | No | Usually | Yes | Usually | Only what Claude Code sends |
| Cost grows with every run | Compute only | Yes | Yes | Yes | Yes, Claude Code usage, capped by `--max-budget` |

---

## What Auttons is not

* It does not write test scripts. Claude Code tests the running app directly, and the map, results and screenshots are saved as plain files in `.testthrough/`.
* It is not a production monitoring tool. It works on your code and your local or staging build.
* It does not fix your code. It finds problems and says where they are; your team fixes them.

---

## Supported stacks

The map is written by Claude Code reading the source, so it is not tied to one framework. It has been run on:

* React + Vite with a Go backend and SQLite ([usememos/memos](https://github.com/usememos/memos), 1,519 files)
* A React + Node monorepo with an Express sync server ([actualbudget/actual](https://github.com/actualbudget/actual), 4,825 files, through the ByteBell graph)
* Plain HTML and Node (`examples/buggy-app`)

Browsers: Chrome (default), Firefox, WebKit and Edge, through Playwright.

---

## Roadmap

* Export a run's flows as plain Playwright test files you can keep and run in CI
* Pick the tests a pull request can break, from the files in its diff
* Explain a failure down to the commit that changed the broken hop
* An MCP server, so coding agents can query the map directly
* A GitHub Action that posts the results on each pull request
* Mobile apps (React Native)
* Models other than Claude

---

## Contributing

Issues and pull requests are welcome.

## License

<!-- TODO: choose a license, for example Apache 2.0 or MIT -->

---

## Sources

1. Atlassian estimate, compiled in "Flaky test statistics", Panto AI: https://www.getpanto.ai/blog/flaky-test-statistics
2. mabl, 2026 State of Quality Engineering, cited by ShiftAsia: https://shiftasia.com/column/test-automation-maintenance/
3. Gradle 2025 Developer Productivity report, cited by Code Board: https://dev.to/code-board/ci-failure-debugging-is-eating-your-engineering-teams-week-73j
4. TU Munich flaky test study, cited by Augment Code: https://www.augmentcode.com/guides/test-maintenance-automation
5. mabl, 2025 State of Testing in DevOps: https://www.mabl.com/reports/testing-in-devops-2025
6. SmartBear, AI Software Quality Gap Report 2026: https://smartbear.com/ai-software-quality-gap-report/
7. Momentic, "The Playwright limitations every engineer needs to understand": https://momentic.ai/blog/what-are-the-limitations-of-playwright
8. QA Wolf, "Three questions to ask about AI testing tools": https://www.qawolf.com/blog/quality-assurance-in-the-age-of-ai-powered-testing-tools
9. "12 best generative AI testing tools (2026)", Hashnode: https://hashnode.com/blog/best-generative-ai-testing-tools-2026
10. "How much does AI test automation really cost your startup in 2026?", Startupik: https://startupik.com/?p=34751
11. Meticulous documentation, network recording and patching: https://app.meticulous.ai/docs/concepts/network-recording-and-patching
