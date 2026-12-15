# testthrough

Claude Code reads your UI code, works out what a user can click, then clicks through every flow in a real browser and reports what is broken in the UI and the API.

## Setup

1. Get an API key at the testthrough sign-up page.
2. Install Claude Code and sign in once (testthrough runs your own Claude Code):
   ```sh
   npm install -g @anthropic-ai/claude-code
   claude
   ```
3. In your app's repository:
   ```sh
   npm install -D testthrough
   npx testthrough login tt_live_...
   npx testthrough run
   ```

`run` starts your app with its `dev` (or `start`) script, waits until it answers, then hands Claude Code a headless Chrome through the Playwright MCP server. Watch it live with `--headed`.

## What happens in a run

1. **Map**: one Claude Code session reads the code and writes `.testthrough/flowmap.json`: every page, every interactive element, its handler, the API calls it makes and the backend line that serves them, grouped into user flows. Repositories over 2,500 files are mapped through the Plumbline code graph when `PLUMBLINE_MCP_URL` and `PLUMBLINE_TOKEN` are set.
2. **Test**: the flows are split into batches; each batch gets its own Claude Code session and browser (`--parallel` runs several at once). Every mapped element is clicked at least once, including the unhappy paths (empty forms, bad input).
3. **Check**: after each flow it reads the browser console and the network log. Any 4xx/5xx, failed request, uncaught error, dead button, blank page or 404 link is a finding.
4. **Report**: `.testthrough/report.md` and `report.json`, with steps to reproduce, evidence, the frontend and backend source lines, and coverage (mapped elements exercised). Screenshots go in `.testthrough/artifacts/`. `--reuse-map` re-tests without mapping again.

## Trace single elements: why and where it fails

```sh
npx testthrough trace "Save" "Sign in"     # elements whose label or id matches
npx testthrough trace --failed             # everything that failed last time
npx testthrough trace                      # every button in the map
```

`trace` uses the saved map. It tests each element on its own: it opens the page, uses the element, and checks the network and console. For each failure it walks the element's trace (UI → handler → API client → route → server → storage) to the first hop that broke. Then it reads that code and says **why** it fails and **where** (file:line). Results go to `.testthrough/trace-report.md` and build up in `trace-results.json`, newest per element.

On the dashboard's Traces view, every element shows its path through the code. **Test this element** or **Trace these** (the filtered list, up to 50) start the same thing from the page.

On localhost, in-app deletes are part of the test. It never makes real payments, sends real emails or deletes the signed-in account.

Claude Code may only read files and drive the browser. It cannot edit your code or run shell commands.

## Options

```
--url <url>          App URL. If it already answers, no server is started.
--start <cmd>        Command that starts the app
--headed             Show the browser window
--browser <name>     chrome (default), firefox, webkit or msedge
--focus <text>       Flows to test first
--max-flows <n>      Test at most n flows
--model <name>       Claude model, e.g. opus or sonnet
--max-budget <usd>   Stop after spending this many dollars
--allow-destructive  Allow deletes and other irreversible actions
--fail-on <level>    Exit 1 on an issue at this level or worse (default critical)
--dry-run            Print the Claude Code command and prompt only
```

Or put them in `testthrough.config.json`:

```json
{
  "start": "npm run dev",
  "focus": "checkout",
  "notes": "Admin pages are at /admin",
  "credentials": { "email": "qa@example.com", "password": "..." }
}
```

Use `TESTTHROUGH_LOGIN_EMAIL` / `TESTTHROUGH_LOGIN_PASSWORD` to keep the test account out of the repository, and `TESTTHROUGH_API_KEY` in CI.

Run it against local or staging builds only, never production.
