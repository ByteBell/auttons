export const MAP_TAG = 'testthrough-flowmap';
export const REPORT_TAG = 'testthrough-report';

const extractJson = (text, tag) => {
  const m = text.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  if (!m) return null;
  const raw = m[1].trim().replace(/^```(?:json)?\s*/, '').replace(/```\s*$/, '');
  try { return JSON.parse(raw); } catch { return null; }
};
export const parseFlowMap = (text) => extractJson(text, MAP_TAG);
export const parseBatchReport = (text) => extractJson(text, REPORT_TAG);
export const TRACE_TAG = 'testthrough-trace';
export const parseTraceReport = (text) => extractJson(text, TRACE_TAG);
export const SERVERS_TAG = 'testthrough-servers';
export const parseServers = (text) => extractJson(text, SERVERS_TAG);
export const DATA_TAG = 'testthrough-data';
export const parseData = (text) => extractJson(text, DATA_TAG);

// ---------------------------------------------------------------- the app's database, read from its code

export const DATA_SCHEMA = `{
  "database": {
    "engine": "sqlite | postgres | mysql | mongodb | other",
    "path": "~/.memos/memos_dev.db",            // sqlite only: the file the LOCAL DEV setup uses (~ for home, else relative to "cwd")
    "cwd": ".",                                 // folder "path" is relative to, from the repo root (usually the backend server's cwd)
    "dsn": "postgres://user:<set me>@localhost:5432/app",   // other engines: the local dev connection string, secrets as "<set me>"
    "server": "backend",                        // id of the server (from servers.json) that owns the database
    "schemaFrom": "where the CURRENT schema is defined, in one sentence (e.g. store/migration/sqlite/LATEST.sql, run on first start)",
    "evidence": ["file:line where the dev path / DSN is chosen"]
  },
  "tables": [
    {
      "name": "memo",
      "purpose": "what one row is, in plain words",
      "evidence": "store/migration/sqlite/LATEST.sql:20",   // the line that creates the table
      "columns": [
        { "name": "id", "type": "INTEGER", "primaryKey": true, "nullable": false, "unique": false, "default": null,
          "references": null,                    // "table.column" for a foreign key (declared, or enforced in code: say which in "note")
          "evidence": "store/migration/sqlite/LATEST.sql:21",   // the line that defines THIS column
          "note": "" }
      ]
    }
  ],
  "seed": {
    "server": "backend",                        // the server the requests go to
    "login": { "username": "tester", "password": "{{password}}" },   // the account the steps create; tests sign in with it
    "steps": [
      {
        "name": "Create the first user (the first user becomes the admin)",
        "method": "POST", "path": "/api/v1/users",
        "headers": { "Authorization": "Bearer {{token}}" },   // only when the endpoint needs it
        "body": { "user": { "username": "tester", "role": "ADMIN", "password": "{{password}}" } },
        "capture": { "token": "json:accessToken" },            // values for later steps: "json:<dot.path>" or "cookie:<name>"
        "expect": [200, 201],
        "writes": ["user"],                                    // tables this step adds rows to
        "evidence": "server/router/api/v1/user_service.go:120"  // the handler that serves this request
      }
    ]
  }
}`;

export const DATA_RULES = `Rules:
- Read the CURRENT schema from the production code: the newest migration state (a LATEST/schema file, or every migration in order), ORM models or schema definitions. Not from tests or fixtures. When engines differ (sqlite/postgres/mysql), describe the one the local dev setup uses.
- Every table and every column carries "evidence": the exact file:line you read that defines it. testthrough opens that line and checks the name is there, so it must be exact. Do not list a table or column you did not see in the code.
- "seed" makes realistic dummy data THROUGH THE APP'S OWN API, so the production code validates every row: create the test account first (it signs in to the UI later), then a handful of rows for each main table a user can create (5-10 total per table is enough), using the real request shapes from the handlers and their request types.
- Send each request exactly as the HTTP layer reads it. For gRPC-gateway / google.api.http routes: body: "*" means the JSON body is the whole request message; body: "<field>" means the JSON body is ONLY that field's message (not wrapped in {"<field>": ...}), and the other request fields (ids such as memoId, spaceId) go in the query string of "path". Use the JSON names the gateway emits (lowerCamelCase unless the code sets proto names).
- Use {{password}} wherever the test account's password goes; testthrough fills in a fresh one. Capture tokens/cookies a later step needs and use them as {{name}}.
- Paths only, no host: testthrough sends them to the local "server" (it knows the port). Never a production URL. No deletes, no admin actions beyond creating the first account.
- Do not run anything and do not open the database: only read code.`;

export function buildDataPrompt({ servers = [], plumbline, graphOnly } = {}) {
  return `Read this repository's code and describe its database for local development: which database the app uses and where, its full current schema, and a plan to fill it with realistic dummy data through the app's own API. Read the code; do not run anything.

${codeSource({ plumbline, graphOnly, what: 'the database, its migrations / schema / models, and the API handlers and request types the dummy data goes through' })}

Servers found in the code earlier (use these ids for "server"):
${servers.map((s) => `- ${s.id}: ${s.name} [${s.kind}]${s.url ? ` ${s.url}` : ''}${s.cwd ? ` (runs in ${s.cwd})` : ''}`).join('\n') || '- (none found yet)'}

${DATA_RULES}

End your final message with one JSON object between <${DATA_TAG}> and </${DATA_TAG}> tags (no comments in the JSON), in this shape:

${DATA_SCHEMA}`;
}

// ---------------------------------------------------------------- servers the app needs, found in its code

export const SERVERS_SCHEMA = `{
  "servers": [
    {
      "id": "backend",                          // short, unique
      "name": "Go API server",
      "kind": "frontend | backend | database | cache | queue | worker | other",
      "role": "what it does for the app, in one plain sentence",
      "command": "go run ./cmd/server --port 8081",   // how a developer starts it locally, from the repo's own scripts/docs
      "cwd": ".",                               // folder to run the command in, relative to the repo root
      "url": "http://localhost:8081",           // where it answers once up (for a database: leave out, give "port")
      "port": 8081,                             // the repository's own default port
      "setPort": "--port",                      // how to start it on another port: a flag ("--port", "-p") or "env:PORT"; leave out if it cannot move
      "env": { "API_URL": "http://localhost:8081" },   // only values the dev setup needs; a secret becomes "<set me>"
      "dependsOn": ["db"],                      // ids that must be up first
      "required": true,                         // false if the UI works without it (e.g. optional AI service)
      "evidence": ["web/vite.config.ts:14", "cmd/server/main.go:30"],
      "notes": "anything a person should know before starting it (first start compiles, needs Docker, ...)"
    }
  ]
}`;

export const SERVERS_RULES = `Rules for "servers":
- List every process that must run for the UI to work in local development: the frontend dev server (exactly one, kind "frontend"), each backend or API, databases, caches, queues and workers.
- Find them in the code, not by guessing: package.json scripts, the dev proxy (vite/webpack/next config, DEV_* env vars), docker-compose/compose files, Procfile, Makefile, cmd/ or main entry points, .env.example, README/CONTRIBUTING run instructions, CI files that start services.
- Commands are what the repository itself says to run. Prefer the plain local command over Docker unless Docker is the only documented way. Make the frontend point at the backend's port when the dev proxy needs it (e.g. an env var on the frontend command).
- "command" runs inside "cwd": do not start it with "cd <cwd> &&". Use the repository's own default ports; testthrough picks another free port itself when one is taken, and rewrites the URLs and env values that point at it.
- "setPort" says how the code lets the port change (a CLI flag or an env var it reads), from the code you read. Leave it out when the port is hard-coded.
- "evidence" lists the file:line references you actually read for each server.
- A database the backend creates itself (embedded SQLite) is not a separate server: say so in the backend's notes instead.`;

/** Where a read-only session gets the code: the ByteBell (Plumbline) graph when it is set up, else the repository on disk. */
export function codeSource({ plumbline, graphOnly, what }) {
  if (!plumbline) return `Read the code of this repository on disk (Read, Glob, Grep) to find ${what}.`;
  const pick = `roll_call once and pick the knowledge whose repo matches this repository${plumbline.repo ? ` (named "${plumbline.repo}")` : ''}; use its newest commit on every call`;
  return graphOnly
    ? `Find ${what} only through the ByteBell code graph (tools mcp__plumbline__*); you have no local file tools. ${pick}. Use stakeout and case_file to locate files, and the_receipts for the exact lines you cite.`
    : `This repository is indexed in the ByteBell code graph (tools mcp__plumbline__*). Use it first to find ${what}: ${pick}; stakeout and case_file to locate the files, the_receipts for exact lines. Graph results are leads: confirm every file:line you cite with a local Read (local files win when they differ), and use Read/Grep for anything the graph misses.`;
}

export function buildServersPrompt({ plumbline, graphOnly } = {}) {
  return `Find every server this repository's web app needs running locally so its UI works end to end, and how to start each one. Read the code; do not run anything.

${codeSource({ plumbline, graphOnly, what: 'the servers, their start commands and ports' })}

${SERVERS_RULES}

End your final message with one JSON object between <${SERVERS_TAG}> and </${SERVERS_TAG}> tags (no comments in the JSON), in this shape:

${SERVERS_SCHEMA}`;
}

// ---------------------------------------------------------------- system prompts

export const MAP_SYSTEM = `You are testthrough's mapper. You read a web app's source code and produce a complete, machine-readable map of everything a user can do in its UI: every page, every interactive element, the handler behind it, the API calls it makes and the backend code that serves them.
You cannot edit files, run commands or open a browser. Your only output is the map.`;

export const TEST_SYSTEM = `You are testthrough, a meticulous QA engineer. You test a running web app the way a real user would and report, with evidence, every place the UI or the API behind it does not work.
You can read the source (Read, Glob, Grep) and drive a real browser (mcp__playwright__*). You cannot edit files or run shell commands. Never fix code; only find and report problems.`;

// ---------------------------------------------------------------- map phase

const MAP_SCHEMA = `{
  "app": { "name": "...", "framework": "e.g. React + Vite, Next.js app router, Vue", "backend": "e.g. Go connect-rpc, Express, Next route handlers", "auth": "how sign-up / sign-in works" },
  "pages": [
    {
      "route": "/settings/account",
      "source": "web/src/pages/Settings.tsx",
      "requiresAuth": true,
      "elements": [
        {
          "id": "settings.account.save",            // unique, stable, dotted
          "label": "Save",                          // visible text or aria-label a user would see
          "kind": "button | link | form | input | select | toggle | tab | menu | modal | upload | other",
          "source": "web/src/components/AccountForm.tsx:88",
          "handler": "handleSave @ web/src/components/AccountForm.tsx:41",
          "api": [ { "method": "PATCH", "path": "/api/v1/users/{id}", "backend": "server/router/user.go:212" } ],
          "trace": [                                // the path from the element down to storage, in call order
            { "layer": "ui", "name": "Save button", "at": "web/src/components/AccountForm.tsx:88", "via": "case_file" },
            { "layer": "handler", "name": "handleSave", "at": "web/src/components/AccountForm.tsx:41", "via": "interrogation" },
            { "layer": "client", "name": "userClient.update", "at": "web/src/api/users.ts:17", "via": "the_receipts" },
            { "layer": "wire", "name": "PATCH /api/v1/users/{id}", "at": "server/router/router.go:55", "via": "collateral_damage" },
            { "layer": "server", "name": "UpdateUser", "at": "server/router/user.go:212", "via": "the_receipts" },
            { "layer": "store", "name": "Store.UpdateUser", "at": "store/user.go:90", "via": "collateral_damage" }
          ],
          "expected": "toast 'Saved' and the new name shows in the header"
        }
      ]
    }
  ],
  "flows": [
    {
      "id": "F01",
      "name": "Change display name",
      "priority": 1,                                // 1 = core, 2 = important, 3 = edge
      "requiresAuth": true,
      "startRoute": "/settings/account",
      "steps": ["Open /settings/account", "Change the name", "Click Save", "Reload and check the name stuck"],
      "elements": ["settings.account.save"]
    }
  ]
}`;

const MAP_RULES = `Rules for the map:
- Include EVERY interactive element on every page, including header/nav/footer items, menus, modals, dropdown items and buttons that only appear after an action. Elements shared across pages (the nav bar) appear once, on the page "*".
- Every element must belong to at least one flow. Order flows by priority: sign-up/sign-in first, then the core feature, then everything else.
- "source", "handler" and "backend" are file:line references you actually saw. Leave a field out rather than guess.
- "trace" follows each element that does something (calls an API, saves, navigates with data) through every layer you can confirm: ui, handler, hook (state or data hook), client (API client call), wire (the route or RPC address), server (the handler that serves it), store (the database or storage call). Leave out layers the app does not have and stop where you could not confirm the next hop. "at" is a file:line you saw; "via" is the tool that found the hop (a Plumbline tool name, or Read / Grep). Plain links and inputs need no trace.
- Flows that need data (edit a memo) start by creating it themselves.
- Mark a step "(external)" only when it reaches outside the app or cannot be undone by the app itself: a real payment, an email or SMS to a real address, deleting the signed-in account, an action on a third-party service. Deleting, clearing or archiving ordinary records in the app is a normal step: mark it "(deletes data)", not "(external)".`;

export function buildMapPrompt({ plumbline, graphOnly, fileCount, focus, notes }) {
  const how = graphOnly
    ? `You have NO local file tools: no Read, Grep or Glob. Explore this repository (${fileCount} files) only through the Plumbline code graph (tools mcp__plumbline__*):

1. roll_call once. Pick the knowledge whose repo matches this repository${plumbline.repo ? ` (named "${plumbline.repo}")` : ''}; use its newest commit on every call.
2. rap_sheet and blueprint: find the frontend subsystems (pages, routes, components) and the backend subsystems (handlers, routers, services).
3. kingpin: the hub files (router, API client, layout/nav).
4. stakeout for the router config and page components; case_file each to get its units with line ranges.
5. case_file each page's component files; list every interactive element and its handler. interrogation a handler when its call chain is not obvious.
6. For each API call, collateral_damage on the API client file with lens ["surfaces"] pairs the frontend call with the backend route that serves it; cross_repo_lookup for a route or RPC name it misses.
7. Confirm every "source", "handler" and "backend" reference with the_receipts (verbatim lines) before you write it; graph summaries are leads, not facts.
8. Use shakedown only to confirm a specific string, never to sweep.`
    : plumbline
    ? `This repository has ${fileCount} files: too many to read one by one. It is indexed in the Plumbline code graph (tools mcp__plumbline__*). Use the graph to build the map, then confirm with local reads:

1. roll_call once. Pick the knowledge whose repo matches this repository${plumbline.repo ? ` (named "${plumbline.repo}")` : ''}; use its newest commit on every call.
2. rap_sheet and blueprint for that repo: find the frontend subsystems (pages, routes, components) and the backend subsystems (handlers, routers, services).
3. kingpin to find the hub files: the router, the API client, the layout/nav.
4. Find every route: stakeout for the router config and page components; case_file each to get its units with line ranges.
5. For each page, case_file its component files and list the interactive elements and their handlers. interrogation a handler when its call chain is not obvious.
6. For each API call a handler makes, run collateral_damage on the API client file with lens ["surfaces"]: it pairs a frontend call with the backend route that serves it, across languages. Use cross_repo_lookup for a route or RPC name the lens misses. Record the backend file:line.
7. RULE: graph summaries are leads, not facts. Before you write a "source", "handler" or "backend" reference, confirm it with the_receipts or a local Read of those lines. Local files win if they disagree with the graph (the index can lag behind the working tree).
8. Use Grep/Read locally for anything the graph misses, such as uncommitted files.`
    : `This repository has ${fileCount} files. Map it by reading the code:

1. Glob for the router or pages (app/ or pages/ in Next.js, src/routes, a react-router config, Vue/Angular/Svelte routes, plain HTML).
2. Read each page component and the components it renders. List every interactive element and its handler.
3. Follow each handler to the API call it makes (fetch, axios, a generated client, tRPC, GraphQL, server actions), then Grep the backend for the route that serves it.
4. Be thorough rather than fast: missed elements are never tested.`;

  return `Map the web app in the current directory.

${how}
${focus ? `\nThe user cares most about: ${focus}. Map those areas in full detail first.\n` : ''}${notes ? `\nNotes from the user:\n${notes}\n` : ''}
${MAP_RULES}

Also record the servers the app needs, under a top-level "servers" key in the map, shaped like this:
${SERVERS_SCHEMA}

${SERVERS_RULES}

End your final message with the map as one JSON object between <${MAP_TAG}> and </${MAP_TAG}> tags, in this shape (no comments in your JSON), plus the "servers" key above:

${MAP_SCHEMA}`;
}

// ---------------------------------------------------------------- test phase

/** Testers get the trace as short "layer name @ file:line" lines: enough to find a cause, fewer tokens. */
function compactTrace(el) {
  if (!Array.isArray(el?.trace)) return el;
  return { ...el, trace: el.trace.map((h) => `${h.layer || '?'} ${h.name || ''}${h.at ? ' @ ' + h.at : ''}`.trim()) };
}

export function buildTestPrompt({ url, app, flows, elements, credentials, allowDestructive, plumbline, graphOnly, notes, batch }) {
  const creds = credentials?.email
    ? `Test account: "${credentials.email}" / "${credentials.password ?? ''}". Sign in with it whenever a flow needs a signed-in user.`
    : `No test account was given. If a flow needs a signed-in user, sign up with a throwaway address such as testthrough+s${batch}-<random>@example.com and a strong password, then sign in. If sign-up is impossible, mark those flows "blocked".`;

  return `The app is running at ${url}. Test the flows below in the browser. You are test session ${batch}; other sessions test other flows, so stay on yours. Make test data look like a real user's ("Weekly groceries", "Q3 planning notes"), with a short random word where a name must be unique; never put session numbers or words like "batch" or "test session" in it.

App: ${JSON.stringify(app || {})}

Flows to test (from the code map):
${JSON.stringify(flows, null, 1)}

Elements these flows touch (id, label, where it lives, what it calls, what should happen):
${JSON.stringify(elements.map(compactTrace), null, 1)}

How to test each flow:
1. Navigate to its startRoute and take a browser_snapshot. Find each element by what you see (label, role); the map tells you what to look for, the snapshot tells you what is really there. An element in the map that is not on the page is a finding.
2. Do every step. After each meaningful action, snapshot again and check the "expected" outcome from the map.
3. After each flow, call browser_console_messages and browser_network_requests. Any uncaught error, failed request, 4xx/5xx response or request that never finishes is a finding.
4. Try the obvious unhappy paths: an empty form, an invalid value, a duplicate entry. The app should show a sensible error, not crash or do nothing.
5. Reload the page after a save to check the data really persisted.
6. A failed step does not end the flow: still click or use EVERY element listed for your flows at least once and record what it did (nothing happening is itself a finding). Mark a flow "blocked" only for elements you truly could not reach, and say which.
7. Problems that show on every page load (a missing favicon, a console error at startup) are reported only by batch 1.
8. Take browser_take_screenshot as evidence for each failure.
9. For each failure, find the cause: ${graphOnly ? 'look up the element\'s handler and the backend file:line from the map with the Plumbline tools (the_receipts, case_file); you have no local file tools' : `read the element's handler and the backend file:line from the map${plumbline ? ' (or follow it with the Plumbline tools, mcp__plumbline__*, when the map has no backend reference)' : ''}`}, and name the most likely line.

What counts as broken: a click that does nothing, a crash, blank page or error boundary, an element that is missing, hidden or unclickable, a form that will not submit, a spinner that never stops, wrong data after an action, data that does not persist, a 404 link, any unhandled 4xx/5xx (a 401/403/422 the UI handles well is fine), uncaught console errors.

${creds}

Rules:
- Stay on ${new URL(url).origin}.
- Never do steps marked "(external)": no real payments, no emails or SMS to real addresses, never delete the signed-in account. Mark those flows "blocked".
- ${allowDestructive ? 'Steps marked "(deletes data)" are allowed: this is a test environment. Do them.' : 'Do steps marked "(deletes data)" only on records you created during this run; otherwise mark the flow "blocked".'}
- A captcha or outside login (Google OAuth) you cannot pass: mark the flow "blocked" and move on.
${notes ? `\nNotes from the user:\n${notes}\n` : ''}
End your final message with one JSON object between <${REPORT_TAG}> and </${REPORT_TAG}> tags:

{
  "flows": [ { "id": "F01", "name": "...", "status": "pass" | "fail" | "blocked", "notes": "what happened" } ],
  "elementsExercised": ["settings.account.save"],          // ids of map elements you actually interacted with
  "elementsMissing": ["settings.account.avatar"],          // ids in the map you could not find on the page
  "issues": [
    {
      "severity": "critical" | "major" | "minor",
      "type": "ui" | "api" | "console" | "navigation" | "persistence",
      "title": "short, specific",
      "flow": "F01",
      "element": "settings.account.save",
      "page": "/settings/account",
      "stepsToReproduce": ["..."],
      "expected": "...",
      "actual": "...",
      "evidence": "METHOD URL -> status, console error text, or screenshot file",
      "frontendSource": "file:line",
      "backendSource": "file:line"
    }
  ]
}

"element" is the map id of the element the issue is about: always set it when the issue comes from using one element, because the dashboard links each issue to that element's code trace.

Status: "blocked" means the app or a rule stopped you (a captcha, an outside login, an "(external)" step). If you run out of turns or budget, give every flow you did not finish the status "not run", never "blocked". Always end with the report, even when you are cut short: report what you did.

Severity: critical = a core flow is unusable or data is lost; major = a feature is broken but there is a workaround; minor = cosmetic or edge case. Report only what you saw in the browser.`;
}

// ---------------------------------------------------------------- trace phase: one element at a time

/** A short session that signs in once and saves the browser's login for the trace sessions. */
export function buildLoginPrompt({ url, credentials }) {
  return `Open ${url} and sign in with the test account "${credentials.email}" / "${credentials.password ?? ''}". Do nothing else in the app.
When you are signed in (you see the app itself, not a sign-in page), call browser_storage_state with no arguments.
Then reply with one line: SIGNED-IN, or FAILED: and the reason.`;
}

export function buildTracePrompt({ url, app, elements, credentials, allowDestructive, plumbline, graphOnly, notes, batch, signedIn }) {
  const creds = signedIn && credentials?.email
    ? `The browser starts already signed in as "${credentials.email}" (a saved login). Do not sign in again. Only if you land on a sign-in page, sign in with "${credentials.email}" / "${credentials.password ?? ''}".`
    : credentials?.email
    ? `Test account: "${credentials.email}" / "${credentials.password ?? ''}". Sign in with it whenever an element needs a signed-in user.`
    : `No test account was given. If an element needs a signed-in user, sign up with a throwaway address such as testthrough+t${batch}-<random>@example.com, then sign in. If that is impossible, mark those elements "blocked".`;
  const codeTools = graphOnly
    ? 'the Plumbline tools (the_receipts for exact lines, case_file, interrogation); you have no local file tools'
    : `Read and Grep${plumbline ? ', or the Plumbline tools (mcp__plumbline__*)' : ''}`;

  return `The app is running at ${url}. Test each element below on its own, the way a user would. For every element that does not work, find out why, and where in the code it breaks.

App: ${JSON.stringify(app || {})}

Elements (id, label, page, what it should do, and its trace: the path through the code from the element down to storage):
${JSON.stringify(elements.map(compactTrace), null, 1)}

For each element, in order:
0. If the element has "reportedBugs", replay each one FIRST, exactly: the same steps and the same kind of input (e.g. a plain text search, not an expression, if that is what the steps say). The element passes only if every reported bug's steps now do what "expected" says. Testing a different case that happens to work is not a pass. Say in "happened" which reported steps you replayed and what you saw.
1. Open its page (sign in first if it needs a signed-in user). Set up only what the element needs, e.g. create a memo before testing a memo's Delete.
2. Use the element once: click it, type in it, pick an option. Right after, call browser_network_requests and browser_console_messages, and snapshot the page.
3. Compare what happened with "expected". It passes if it did that.
4. If it failed, walk its trace from the top and find the first hop that broke:
   - No request went out: the break is in the ui, handler, hook or client hop. Read those lines.
   - A request went out and failed (4xx/5xx) or returned wrong data: the break is in the wire, server or store hop. Read the server code.
   - The request worked but the page did not update: the break is back in the client or the UI state.
   Read the code at that hop with ${codeTools}, and name the exact line. "why" says in one or two plain sentences what that code does wrong. "where" is that hop: its layer and file:line. If the element has no trace, follow its handler yourself.
5. For each failure, take browser_take_screenshot (no filename argument) while the error is on screen: the error message, the dead dialog, the wrong data. Take it right after the failing action, so the newest screenshot of the session shows the failure.

${creds}

Rules:
- Stay on ${new URL(url).origin}.
- Never do anything marked "(external)": no real payments, no emails or SMS to real addresses, never delete the signed-in account. Mark those elements "blocked".
- ${allowDestructive ? 'Elements marked "(deletes data)" are allowed: this is a test environment.' : 'Use elements marked "(deletes data)" only on records you created; otherwise mark them "blocked".'}
${notes ? `\nNotes from the user:\n${notes}\n` : ''}
End your final message with one JSON object between <${TRACE_TAG}> and </${TRACE_TAG}> tags:

{
  "results": [
    {
      "element": "settings.account.save",
      "status": "pass" | "fail" | "blocked" | "not run",
      "severity": "critical" | "major" | "minor",       // only for "fail"
      "happened": "what you saw when you used it",
      "why": "the cause, in one or two plain sentences",   // only for "fail"
      "where": { "layer": "server", "at": "server/router/user.go:214" },   // only for "fail": the hop that broke
      "steps": ["Open /settings/account", "Click Save"],    // the exact steps you did, so the failure can be replayed
      "evidence": "METHOD URL -> status, console error text, or screenshot file"
    }
  ]
}

Give one result for every element listed. If you run out of turns or budget, mark the rest "not run" and still end with the report. Severity: critical = a core feature is unusable or data is lost; major = broken with a workaround; minor = cosmetic.`;
}
