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

End your final message with the map as one JSON object between <${MAP_TAG}> and </${MAP_TAG}> tags, in this shape (no comments in your JSON):

${MAP_SCHEMA}`;
}

// ---------------------------------------------------------------- test phase

export function buildTestPrompt({ url, app, flows, elements, credentials, allowDestructive, plumbline, graphOnly, notes, batch }) {
  const creds = credentials?.email
    ? `Test account: "${credentials.email}" / "${credentials.password ?? ''}". Sign in with it whenever a flow needs a signed-in user.`
    : `No test account was given. If a flow needs a signed-in user, sign up with a throwaway address such as testthrough+${batch}-<random>@example.com and a strong password, then sign in. If sign-up is impossible, mark those flows "blocked".`;

  return `The app is running at ${url}. Test the flows below in the browser. You are batch ${batch}; other batches test other flows, so stay on yours.

App: ${JSON.stringify(app || {})}

Flows to test (from the code map):
${JSON.stringify(flows, null, 1)}

Elements these flows touch (id, label, where it lives, what it calls, what should happen):
${JSON.stringify(elements, null, 1)}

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

Status: "blocked" means the app or a rule stopped you (a captcha, an outside login, an "(external)" step). If you run out of turns or budget, give every flow you did not finish the status "not run", never "blocked". Always end with the report, even when you are cut short: report what you did.

Severity: critical = a core flow is unusable or data is lost; major = a feature is broken but there is a workaround; minor = cosmetic or edge case. Report only what you saw in the browser.`;
}
