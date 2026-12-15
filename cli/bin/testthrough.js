#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { mkdirSync, existsSync, appendFileSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, basename } from 'node:path';
import { spawn } from 'node:child_process';
import { saveKey, loadKey, loadProjectConfig, API_URL } from '../src/config.js';
import * as api from '../src/api.js';
import { detectStartCommand, startDevServer, isUp } from '../src/devserver.js';
import { claudeInstalled, writeMcpConfig, claudeArgs, runClaude, describeTool, contextKind } from '../src/claude.js';
import { MAP_SYSTEM, TEST_SYSTEM, buildMapPrompt, buildTestPrompt, buildTracePrompt, parseFlowMap, parseBatchReport, parseTraceReport } from '../src/prompt.js';
import { normalizeMap, batchFlows, mergeReports } from '../src/flows.js';
import { countFiles, LARGE_REPO_FILES } from '../src/repo.js';
import { plumblineConfig, checkPlumbline } from '../src/plumbline.js';
import { writeReports, printSummary } from '../src/report.js';
import { createEventLog } from '../src/events.js';
import { startDashboard } from '../src/dashboard.js';
import { summarizeTokens, repoUrl, fmt, analyzeTranscript } from '../src/tokens.js';

const log = (...a) => console.log(...a);
let events = { emit() {} };
const die = (msg) => {
  events.emit('error', { message: msg });
  console.error(`\ntestthrough: ${msg}`);
  process.exit(2);
};

const HELP = `testthrough: Claude Code maps your app's UI from the code, clicks through every flow in a real browser, and reports what is broken.

Usage:
  testthrough login <api-key>   Save your API key (get one at ${API_URL})
  testthrough whoami            Show the account and runs left this month
  testthrough rotate-key        Replace your API key with a new one
  testthrough map               Only build the flow map (.testthrough/flowmap.json)
  testthrough run [options]     Map the app, then test every flow
  testthrough trace [names...]  Test elements one at a time by name (e.g. "Save" "Sign in"),
                                and say why and where each failure breaks in the code.
                                No names: every button. Uses the saved map.
  testthrough dashboard         Open the live dashboard for this repository's runs
  testthrough tokens            Token breakdown of the last run, from its transcripts

Options:
  --url <url>          App URL. If it already answers, no server is started.
  --start <cmd>        Command that starts the app (default: the dev/start script)
  --headed             Show the browser windows
  --browser <name>     chrome (default), firefox, webkit or msedge
  --focus <text>       Areas to map and test first, e.g. "checkout and settings"
  --reuse-map          Test from the last flowmap.json instead of mapping again
  --only <ids>         Test only these flows, e.g. F03,F11 (implies --reuse-map)
  --retry              Re-test flows the last run did not run or found blocked,
                       keeping its other results (implies --reuse-map)
  --batch-size <n>     Flows per Claude Code session (default 5; 4 with Plumbline)
  --parallel <n>       Browser sessions at once (default 1)
  --model <name>       Claude model for Claude Code, e.g. opus or sonnet
  --max-budget <usd>   Total Claude Code spend for the run, across all sessions
  --allow-destructive  Allow in-app deletes on a non-local URL (always on for localhost)
  --fail-on <level>    Exit 1 on an issue at this level or worse:
                       critical (default), major, minor or never
  --graph-only         Explore the code only through the Plumbline graph: no Read/Grep/Glob
  --ids <ids>          trace: these element ids, e.g. editor.save,auth.signin
  --all                trace: every element, not only buttons
  --failed             trace: only elements that failed last time
  --out <name>         Write this run to .testthrough/<name>/ (e.g. graph), to keep runs side by side
  --port <n>           Dashboard port (default 4800)
  --no-dashboard       Do not start the live dashboard
  --dry-run            Print the plan and the prompts, run nothing

Large repositories (over ${LARGE_REPO_FILES} files) are mapped through the Plumbline code
graph when it is set up: PLUMBLINE_MCP_URL, PLUMBLINE_TOKEN, and optionally
PLUMBLINE_REPO (the repository's name in the index).

Settings can live in testthrough.config.json:
  { "url": "...", "start": "...", "focus": "...", "notes": "...",
    "credentials": { "email": "...", "password": "..." },
    "plumbline": { "url": "...", "repo": "..." } }
Test account env vars: TESTTHROUGH_LOGIN_EMAIL, TESTTHROUGH_LOGIN_PASSWORD.
`;

async function main() {
  const { values: o, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      url: { type: 'string' }, start: { type: 'string' }, headed: { type: 'boolean' },
      browser: { type: 'string' }, focus: { type: 'string' }, 'reuse-map': { type: 'boolean' },
      'batch-size': { type: 'string' }, parallel: { type: 'string' },
      model: { type: 'string' }, 'max-budget': { type: 'string' },
      'allow-destructive': { type: 'boolean' }, 'fail-on': { type: 'string' },
      port: { type: 'string' }, 'no-dashboard': { type: 'boolean' },
      only: { type: 'string' }, retry: { type: 'boolean' },
      out: { type: 'string' }, 'graph-only': { type: 'boolean' },
      ids: { type: 'string' }, all: { type: 'boolean' }, failed: { type: 'boolean' },
      'dry-run': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  });
  const [cmd, arg] = positionals;
  if (!cmd || o.help) return log(HELP);

  if (cmd === 'login') {
    if (!arg) die(`Usage: testthrough login <api-key>. Get a key at ${API_URL}`);
    const info = await api.me(arg).catch((e) => die(e.message));
    return log(`Logged in as ${info.email}. ${info.runsRemaining} runs left this month. Key saved to ${saveKey(arg)}`);
  }
  if (cmd === 'whoami') {
    const info = await api.me(requireKey()).catch((e) => die(e.message));
    return log(`${info.email}: ${info.runsUsed}/${info.runsLimit} runs used this month`);
  }
  if (cmd === 'rotate-key') {
    const { apiKey } = await api.rotateKey(requireKey()).catch((e) => die(e.message));
    saveKey(apiKey);
    return log('Your old key no longer works. The new key is saved locally; update TESTTHROUGH_API_KEY in CI if you use it there.');
  }
  if (cmd === 'dashboard') {
    const outDir = join(process.cwd(), '.testthrough');
    mkdirSync(outDir, { recursive: true });
    const d = await startDashboard({ outDir, port: Number(o.port) || 4800 });
    log(`Dashboard: ${d.url}  (shows the latest run in ${outDir}; live while a run is going. Ctrl+C to stop.)`);
    openBrowser(d.url);
    return;   // the server keeps the process alive
  }
  if (cmd === 'tokens') return tokensCommand();
  if (cmd !== 'run' && cmd !== 'map' && cmd !== 'trace') die(`Unknown command "${cmd}". Run testthrough --help`);

  // ---------------------------------------------------------------- setup
  const cwd = process.cwd();
  const cfg = loadProjectConfig(cwd);
  const outName = o.out ? o.out.replace(/[^\w-]/g, '') : '';
  const outDir = join(cwd, '.testthrough', outName);
  mkdirSync(outDir, { recursive: true });
  ignoreOutputDir(cwd);

  const fileCount = countFiles(cwd);
  const plumbline = plumblineConfig(cfg);
  const graphOnly = !!o['graph-only'];
  if (graphOnly && !plumbline) die('--graph-only needs the Plumbline graph: set PLUMBLINE_MCP_URL and PLUMBLINE_TOKEN.');
  const mode = graphOnly ? 'graph-only' : plumbline ? 'plumbline' : 'local';
  const opt = (k, ck = k) => o[k] ?? cfg[ck];
  const budget = Number(opt('max-budget', 'maxBudget')) || null;
  const batchSize = Number(opt('batch-size', 'batchSize')) || (plumbline ? 4 : 5);
  const reuseMap = o['reuse-map'] || o.retry || !!o.only || cmd === 'trace';
  const parallel = Math.max(1, Number(opt('parallel')) || 1);
  const model = opt('model');
  const credentials = {
    email: process.env.TESTTHROUGH_LOGIN_EMAIL || cfg.credentials?.email,
    password: process.env.TESTTHROUGH_LOGIN_PASSWORD || cfg.credentials?.password,
  };
  const common = { focus: opt('focus'), notes: cfg.notes };

  log(`Repository: ${fileCount} files. Mapping with ${plumbline ? `the Plumbline code graph (${plumbline.url})` : 'local code search'}.`);
  if (!plumbline && fileCount > LARGE_REPO_FILES) {
    log(`Warning: over ${LARGE_REPO_FILES} files. Local search will likely miss flows; set PLUMBLINE_MCP_URL and PLUMBLINE_TOKEN to map through the code graph.`);
  }

  const mapMcp = writeMcpConfig(join(outDir, 'mcp-map.json'), { plumbline });
  const mapArgs = (maxBudgetUsd) => claudeArgs({ mcpConfig: mapMcp, system: MAP_SYSTEM, plumbline, graphOnly, model, maxBudgetUsd });
  const mapPrompt = buildMapPrompt({ plumbline, graphOnly, fileCount, ...common });

  if (o['dry-run']) {
    log(`\n# Map session\nclaude ${quote(mapArgs(budget))}\n\n${mapPrompt}`);
    log(`\n# Then ${batchSize} flows per test session, ${parallel} at a time, each with a headless browser${plumbline ? ' and Plumbline' : ''}.`);
    return;
  }

  const key = requireKey();
  const version = claudeInstalled() || die('Claude Code is not installed. Install it with "npm install -g @anthropic-ai/claude-code", run "claude" once to sign in, then try again.');
  if (plumbline) {
    const problem = await checkPlumbline(plumbline);
    if (problem) die(problem);
  }
  const account = await api.me(key).catch((e) => die(e.message));
  log(`testthrough · ${account.email} · ${account.runsRemaining} runs left · Claude Code ${version}`);

  // ---------------------------------------------------------------- live dashboard
  writeFileSync(join(outDir, 'run-options.json'), JSON.stringify({
    start: opt('start') || null, url: opt('url') || null, parallel, budget, batchSize: o['batch-size'] || null,
    model: model || null, focus: opt('focus') || null, browser: opt('browser') || null, credentials,
  }, null, 2), { mode: 0o600 });
  // A trace run keeps its own event log, so the main run's view (map, flows, issues) stays as it was.
  events = createEventLog(join(outDir, cmd === 'trace' ? 'trace-events.jsonl' : 'events.jsonl'));
  let dashboard = null;
  if (!o['no-dashboard'] && cmd !== 'trace') {
    dashboard = await startDashboard({ outDir, port: Number(o.port) || 4800 }).catch(() => null);
    if (dashboard) { log(`\nLive dashboard: ${dashboard.url}\n`); openBrowser(dashboard.url); }
  }
  events.emit('run.start', { repo: repoName(cwd), repoUrl: repoUrl(cwd), fileCount, mode, budget, plumbline: plumbline?.url || null, plumblineRepo: plumbline?.repo || null, largeRepo: LARGE_REPO_FILES });

  const spend = { cost: 0, turns: 0, sessions: 0 };
  const sessionResults = [];
  let reserved = 0;   // budget handed to sessions still running
  const remaining = () => (budget ? budget - spend.cost - reserved : null);
  const addSpend = (res) => {
    spend.cost += res.costUsd; spend.turns += res.turns; spend.sessions++;
    sessionResults.push(res);
    events.emit('cost', { total: spend.cost, budget });
  };

  // ---------------------------------------------------------------- map
  const mapFile = join(outDir, 'flowmap.json');
  let rawMap;
  events.emit('phase', { name: 'map', label: plumbline ? 'Mapping the UI through the Plumbline code graph' : 'Mapping the UI from the code' });
  if (reuseMap && existsSync(mapFile)) {
    rawMap = JSON.parse(readFileSync(mapFile, 'utf8'));
    log(`Using the saved map: ${mapFile}`);
  } else {
    log('\nMapping the UI from the code...');
    const res = await runClaude({
      cwd, prompt: mapPrompt, args: mapArgs(remaining()), log, session: 'map', events,
      transcriptFile: join(outDir, 'transcript-map.jsonl'),
    }).catch((e) => die(e.message));
    addSpend(res);
    rawMap = parseFlowMap(res.text);
    if (!rawMap) die(`The map session ended (${res.subtype}) without a flow map. Transcript: ${join(outDir, 'transcript-map.jsonl')}`);
    writeFileSync(mapFile, JSON.stringify(rawMap, null, 2));
  }
  const { map, elements } = normalizeMap(rawMap);
  const fullFlows = [...map.flows];
  events.emit('map.ready', { map: { app: map.app, pages: map.pages, flows: map.flows } });
  log(`Map: ${map.pages.length} pages, ${elements.size} interactive elements, ${map.flows.length} flows ($${spend.cost.toFixed(2)} so far). Saved to ${mapFile}`);
  if (cmd === 'map') return finish(dashboard);
  if (!map.flows.length) die('The map has no flows to test.');

  // ---------------------------------------------------------------- start the app
  events.emit('phase', { name: 'app', label: 'Starting the app' });
  let url = opt('url');
  let server = null;
  if (!(url && await isUp(url))) {
    const startCmd = opt('start') || detectStartCommand(cwd);
    if (!startCmd) die('No URL answered and no dev/start script was found. Pass --url or --start.');
    log(`\nStarting the app: ${startCmd}`);
    events.emit('app.log', { line: `$ ${startCmd}\n` });
    server = await startDevServer({ cwd, command: startCmd, url, log, onOutput: (line) => events.emit('app.log', { line }) })
      .catch((e) => die(e.message));
    url = server.url;
  }
  events.emit('app.ready', { url });
  const cleanup = () => server?.stop();
  process.on('SIGINT', () => { cleanup(); process.exit(130); });

  // In-app deletes are fine against a local dev server; elsewhere they need --allow-destructive.
  const isLocal = /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)$/.test(new URL(url).hostname);
  const allowDeletes = opt('allow-destructive', 'allowDestructive') ?? isLocal;

  const { runId } = await api.startRun(key, repoName(cwd)).catch((e) => { cleanup(); die(e.message); });

  if (cmd === 'trace') {
    return traceElements({
      o, names: positionals.slice(1), cwd, outDir, map, elements, url, cleanup, key, runId, mode,
      credentials, plumbline, graphOnly, model, opt, allowDeletes, notes: cfg.notes,
      batchSize: Number(opt('batch-size', 'batchSize')) || 6, parallel, budget, remaining, addSpend, spend, sessionResults,
      reserve: (d) => { reserved += d; },
    });
  }

  // ---------------------------------------------------------------- test, in batches
  // Which flows to test: all, --only, or --retry (keeping the last report's other results).
  const carried = [];
  if (o.only) {
    const want = new Set(o.only.split(',').map((s) => s.trim().toUpperCase()));
    map.flows = map.flows.filter((f) => want.has(f.id.toUpperCase()));
    if (!map.flows.length) die(`None of --only ${o.only} is in the map.`);
  } else if (o.retry) {
    const prevFile = join(outDir, 'report.json');
    if (!existsSync(prevFile)) die('--retry needs a previous report.json.');
    const prev = JSON.parse(readFileSync(prevFile, 'utf8'));
    const done = (prev.flows || []).filter((f) => f.status === 'pass' || f.status === 'fail');
    const doneIds = new Set(done.map((f) => f.id));
    const gaps = new Set([...(prev.coverage?.untested || []), ...(prev.coverage?.missingOnPage || [])]);
    carried.push({
      flows: done, issues: prev.issues || [],
      elementsExercised: [...elements.keys()].filter((id) => !gaps.has(id)),
      elementsMissing: prev.coverage?.missingOnPage || [],
    });
    map.flows = map.flows.filter((f) => !doneIds.has(f.id));
    // Show the kept results on the dashboard now, not only when the retry ends.
    events.emit('batch.end', { batch: 'kept', ok: true, flows: done, issues: prev.issues || [], exercised: carried[0].elementsExercised });
    log(`Retrying ${map.flows.length} flows; keeping ${done.length} results from the last run.`);
    if (!map.flows.length) die('Every flow already passed or failed in the last run.');
  }
  const testFlows = map.flows;
  const COST_PER_FLOW = plumbline ? 0.4 : 0.3;   // rough, from real runs
  const estimate = testFlows.length * COST_PER_FLOW;
  const leftNow = remaining();
  log(`Estimated test cost: about $${estimate.toFixed(2)} for ${testFlows.length} flows${leftNow !== null ? `; budget left $${leftNow.toFixed(2)}` : ''}.`);
  if (leftNow !== null && leftNow < estimate) {
    const msg = `The budget left ($${leftNow.toFixed(2)}) is below the estimate; some flows will likely not run. Raise --max-budget, narrow with --focus, or finish later with --retry.`;
    log(`Warning: ${msg}`);
    events.emit('error', { message: msg });
  }
  const batches = batchFlows(map, elements, batchSize);
  let flowsLeft = testFlows.length;
  events.emit('phase', { name: 'test', label: `Testing ${map.flows.length} flows in ${batches.length} browser session(s), ${parallel} at a time` });
  log(`\nTesting ${map.flows.length} flows at ${url} in ${batches.length} session(s), ${parallel} at a time${o.headed ? ', browser visible' : ', headless'}...`);

  const reports = [];
  let next = 0;
  const worker = async () => {
    while (next < batches.length) {
      const i = next++;
      const name = `b${i + 1}`;
      const b = batches[i];
      const flowIds = b.flows.map((f) => f.id);
      const left = remaining();
      if (left !== null && left <= 0.25) {
        log(`  [${name}] skipped: budget used up`);
        events.emit('batch.end', { batch: name, ok: false, flows: [], message: 'skipped: budget used up' });
        continue;
      }
      const tag = batches.length > 1 ? `[${name}] ` : '';
      const mcp = writeMcpConfig(join(outDir, `mcp-test-${i + 1}.json`), {
        playwright: { headed: o.headed, browser: opt('browser'), artifactsDir: join(outDir, 'artifacts', name) },
        plumbline,
      });
      // A share of what is left in proportion to this batch's flows, held back until it ends.
      const share = left !== null ? Math.max(0, left * (b.flows.length / Math.max(flowsLeft, b.flows.length))) : null;
      flowsLeft -= b.flows.length;
      if (share) reserved += share;
      log(`  ${tag}${flowIds.join(', ')}`);
      events.emit('batch.start', { batch: name, flows: flowIds });
      try {
        const res = await runClaude({
          cwd, log, prefix: tag, session: name, events,
          args: claudeArgs({ mcpConfig: mcp, system: TEST_SYSTEM, browser: true, plumbline, graphOnly, model, maxBudgetUsd: share }),
          prompt: buildTestPrompt({
            url, app: map.app, flows: b.flows, elements: b.elements, credentials, plumbline, graphOnly, batch: i + 1,
            allowDestructive: allowDeletes, notes: cfg.notes,
          }),
          transcriptFile: join(outDir, `transcript-test-${i + 1}.jsonl`),
        });
        if (share) reserved -= share;
        addSpend(res);
        const r = parseBatchReport(res.text);
        if (r) {
          reports.push(r);
          events.emit('batch.end', { batch: name, ok: true, costUsd: res.costUsd, flows: r.flows || [], issues: r.issues || [], exercised: r.elementsExercised || [] });
        } else {
          log(`  ${tag}ended (${res.subtype}) without a report; its flows count as not run`);
          events.emit('batch.end', { batch: name, ok: false, flows: [], message: `ended (${res.subtype}) without a report` });
        }
      } catch (e) {
        if (share) reserved -= share;
        log(`  ${tag}failed: ${e.message.split('\n')[0]}`);
        events.emit('batch.end', { batch: name, ok: false, flows: [], message: e.message.split('\n')[0] });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel, batches.length) }, worker));
  cleanup();

  // ---------------------------------------------------------------- report
  events.emit('phase', { name: 'report', label: 'Writing the report' });
  map.flows = fullFlows;
  const merged = mergeReports(map, elements, [...carried, ...reports]);
  const report = {
    url, date: new Date().toISOString(), mode, fileCount,
    costUsd: spend.cost, turns: spend.turns, sessions: spend.sessions,
    app: map.app, repoUrl: repoUrl(cwd), tokens: summarizeTokens(sessionResults), ...merged,
  };
  const files = writeReports(outDir, report);
  events.emit('run.end', { report });
  printSummary(report, log);
  log(`Tokens: ${fmt(report.tokens.total)} processed, ${fmt(report.tokens.understanding)} spent reading the code (${report.tokens.filesRead} file reads)${report.tokens.graphSaved ? `, Plumbline saved ${fmt(report.tokens.graphSaved)}` : ''}`);
  log(`\nReport: ${files.md}\nFlow map: ${mapFile}\nScreenshots: ${join(outDir, 'artifacts')}\nCost: $${spend.cost.toFixed(2)} over ${spend.sessions} Claude Code sessions`);

  await api.finishRun(key, runId, {
    status: reports.length ? 'finished' : 'no-report', mode,
    flowsTested: merged.flows.filter((f) => f.status !== 'not run').length,
    issuesFound: merged.issues.length,
    critical: merged.issues.filter((i) => i.severity === 'critical').length,
    coverage: merged.coverage.percent, costUsd: spend.cost,
    summary: `${merged.issues.length} issues, ${merged.coverage.percent}% coverage`,
  });

  const levels = { critical: ['critical'], major: ['critical', 'major'], minor: ['critical', 'major', 'minor'], never: [] };
  const failOn = levels[opt('fail-on', 'failOn')] || levels.critical;
  finish(dashboard, merged.issues.some((i) => failOn.includes(i.severity)) ? 1 : 0);
}

/**
 * testthrough trace: tests the chosen elements one at a time and, for each
 * failure, asks why and at which hop of the element's code trace it breaks.
 * Results merge into trace-results.json, newest per element, so repeated
 * traces build up one picture the dashboard shows on the Traces view.
 */
async function traceElements(c) {
  const { o, names, cwd, outDir, map, elements, url, cleanup, key, runId, mode, budget, remaining, addSpend, spend, sessionResults } = c;
  const resultsFile = join(outDir, 'trace-results.json');
  const prev = existsSync(resultsFile) ? JSON.parse(readFileSync(resultsFile, 'utf8')) : { results: {} };

  // Which elements: --ids, names, --failed, or every button (--all: every element).
  let picked = [...elements.values()];
  const lower = (s) => String(s || '').toLowerCase();
  if (o.ids) {
    const want = new Set(o.ids.split(',').map((s) => s.trim()));
    picked = picked.filter((e) => want.has(e.id));
  } else if (names.length) {
    picked = picked.filter((e) => names.some((n) => lower(e.label).includes(lower(n)) || lower(e.id).includes(lower(n))));
  } else if (!o.all) {
    picked = picked.filter((e) => !e.kind || /button|upload|toggle|menu/.test(e.kind));
  }
  if (o.failed) {
    const failed = new Set(Object.values(prev.results).filter((r) => r.status === 'fail').map((r) => r.element));
    const report = existsSync(join(outDir, 'report.json')) ? JSON.parse(readFileSync(join(outDir, 'report.json'), 'utf8')) : null;
    for (const i of report?.issues || []) if (i.element) failed.add(i.element);
    picked = picked.filter((e) => failed.has(e.id));
  }
  if (!picked.length) { cleanup(); die(`No element of the map matches ${o.ids || names.map((n) => `"${n}"`).join(', ') || (o.failed ? '--failed' : 'a button')}. Element ids and labels are in ${join(outDir, 'flowmap.json')}.`); }

  // Elements on the same page go to the same session, a few at a time.
  const byPage = new Map();
  for (const e of picked) { if (!byPage.has(e.page)) byPage.set(e.page, []); byPage.get(e.page).push(e); }
  const batches = [];
  for (const list of byPage.values()) for (let i = 0; i < list.length; i += c.batchSize) batches.push(list.slice(i, i + c.batchSize));

  const COST_PER_ELEMENT = 0.12;   // rough
  const left = remaining();
  log(`\nTracing ${picked.length} element(s) in ${batches.length} session(s): about $${(picked.length * COST_PER_ELEMENT).toFixed(2)}${left !== null ? `; budget $${left.toFixed(2)}` : ''}.`);
  events.emit('phase', { name: 'test', label: `Tracing ${picked.length} elements in ${batches.length} browser session(s)` });

  const results = [];
  let next = 0, elementsLeft = picked.length;
  const worker = async () => {
    while (next < batches.length) {
      const i = next++;
      const name = `t${i + 1}`;
      const els = batches[i];
      const ids = els.map((e) => e.id);
      const notRun = (why) => results.push(...ids.map((id) => ({ element: id, status: 'not run', happened: why })));
      const leftNow = remaining();
      if (leftNow !== null && leftNow <= 0.25) { notRun('budget used up'); events.emit('trace.end', { batch: name, ok: false, results: [], message: 'skipped: budget used up' }); continue; }
      const share = leftNow !== null ? Math.max(0, leftNow * (els.length / Math.max(elementsLeft, els.length))) : null;
      elementsLeft -= els.length;
      if (share) c.reserve(share);
      const tag = batches.length > 1 ? `[${name}] ` : '';
      log(`  ${tag}${els.map((e) => e.label || e.id).join(', ')}`);
      events.emit('trace.start', { batch: name, elements: ids });
      const mcp = writeMcpConfig(join(outDir, `mcp-trace-${i + 1}.json`), {
        playwright: { headed: o.headed, browser: c.opt('browser'), artifactsDir: join(outDir, 'artifacts', name) }, plumbline: c.plumbline,
      });
      try {
        const res = await runClaude({
          cwd, log, prefix: tag, session: name, events,
          args: claudeArgs({ mcpConfig: mcp, system: TEST_SYSTEM, browser: true, plumbline: c.plumbline, graphOnly: c.graphOnly, model: c.model, maxBudgetUsd: share }),
          prompt: buildTracePrompt({ url, app: map.app, elements: els, credentials: c.credentials, plumbline: c.plumbline, graphOnly: c.graphOnly, allowDestructive: c.allowDeletes, notes: c.notes, batch: i + 1 }),
          transcriptFile: join(outDir, `transcript-trace-${i + 1}.jsonl`),
        });
        if (share) c.reserve(-share);
        addSpend(res);
        const r = parseTraceReport(res.text);
        const got = (r?.results || []).filter((x) => ids.includes(x.element));
        const missing = ids.filter((id) => !got.some((x) => x.element === id));
        results.push(...got);
        if (missing.length) notRun(r ? 'not in the session report' : `session ended (${res.subtype}) without a report`);
        events.emit('trace.end', { batch: name, ok: !!r, results: got, costUsd: res.costUsd });
      } catch (e) {
        if (c.reserve && share) c.reserve(-share);
        notRun(e.message.split('\n')[0]);
        events.emit('trace.end', { batch: name, ok: false, results: [], message: e.message.split('\n')[0] });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(c.parallel, batches.length) }, worker));
  cleanup();

  // Merge into trace-results.json: the newest result per element wins.
  const t = new Date().toISOString();
  for (const r of results) {
    const e = elements.get(r.element);
    prev.results[r.element] = { ...r, label: e?.label, page: e?.page, testedAt: t };
  }
  prev.updated = t;
  writeFileSync(resultsFile, JSON.stringify(prev, null, 2));
  const md = traceMarkdown(results, elements, url, spend.cost);
  writeFileSync(join(outDir, 'trace-report.md'), md);
  events.emit('trace.done', { results, costUsd: spend.cost });

  // Terminal summary: each element, and for failures why and where.
  const icon = { pass: '✓', fail: '✗', blocked: '–', 'not run': '·' };
  log('');
  for (const r of results) {
    const e = elements.get(r.element);
    log(`${icon[r.status] || '?'} ${e?.label || r.element}  (${e?.page || ''} · ${r.element})  ${r.status}`);
    if (r.status === 'fail') {
      log(`    what:  ${r.happened || ''}`);
      log(`    why:   ${r.why || 'not found'}`);
      log(`    where: ${r.where?.at ? `${r.where.layer || ''} ${r.where.at}`.trim() : 'not found'}`);
    }
  }
  const n = (s) => results.filter((r) => r.status === s).length;
  log(`\n${n('pass')} passed, ${n('fail')} failed, ${n('blocked')} blocked, ${n('not run')} not run. Cost $${spend.cost.toFixed(2)}.`);
  log(`Report: ${join(outDir, 'trace-report.md')}\nOn the dashboard: testthrough dashboard, Traces view.`);
  if (sessionResults.length) events.emit('tokens', { tokens: summarizeTokens(sessionResults) });

  await api.finishRun(key, runId, {
    status: 'finished', mode: `trace-${mode}`, flowsTested: results.length - n('not run'), issuesFound: n('fail'),
    critical: results.filter((r) => r.status === 'fail' && r.severity === 'critical').length,
    coverage: Math.round(((results.length - n('not run')) / results.length) * 100), costUsd: spend.cost,
    summary: `trace: ${n('pass')} pass, ${n('fail')} fail`,
  }).catch(() => {});
  process.exit(n('fail') && budget !== 0 && o['fail-on'] !== 'never' ? 1 : 0);
}

/** trace-report.md: one row per element, then the why and where of each failure. */
function traceMarkdown(results, elements, url, cost) {
  const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const lines = [`# Element trace: ${url}`, '', `${new Date().toISOString()} · ${results.length} elements · $${cost.toFixed(2)}`, '',
    '| Element | Page | Result | Why | Where |', '|---|---|---|---|---|'];
  for (const r of results) {
    const e = elements.get(r.element);
    lines.push(`| ${cell(e?.label || r.element)} \`${cell(r.element)}\` | \`${cell(e?.page)}\` | ${r.status} | ${cell(r.status === 'fail' ? r.why : r.happened)} | ${r.where?.at ? `\`${cell(r.where.at)}\` (${cell(r.where.layer)})` : ''} |`);
  }
  const fails = results.filter((r) => r.status === 'fail');
  if (fails.length) lines.push('', '## Failures', '');
  for (const r of fails) {
    const e = elements.get(r.element);
    lines.push(`### ${e?.label || r.element} (${r.severity || 'unrated'})`, '',
      `- **What happened:** ${r.happened || ''}`, `- **Why:** ${r.why || 'not found'}`,
      `- **Where:** ${r.where?.at ? `\`${r.where.at}\` (${r.where.layer || 'unknown layer'})` : 'not found'}`,
      ...(r.evidence ? [`- **Evidence:** \`${r.evidence}\``] : []),
      ...((e?.trace || []).length ? ['', 'Trace:', '', ...e.trace.map((h) => `${h.at && h.at === r.where?.at ? '**→** ' : '- '}${h.layer}: ${h.name}${h.at ? ` \`${h.at}\`` : ''}`)] : []), '');
  }
  return lines.join('\n') + '\n';
}

/**
 * Recomputes token figures from the saved transcripts of the last run, adds
 * them to report.json / report.md, and sends them to an open dashboard.
 */
function tokensCommand() {
  const outDir = join(process.cwd(), '.testthrough');
  const files = existsSync(outDir) ? readdirSync(outDir).filter((f) => /^transcript-.*\.jsonl$/.test(f)).sort() : [];
  if (!files.length) die(`No transcripts in ${outDir}. Run testthrough first.`);
  const sessions = files.map((f) => {
    const name = f === 'transcript-map.jsonl' ? 'map' : `b${f.match(/(\d+)/)?.[1]}`;
    return analyzeTranscript(readFileSync(join(outDir, f), 'utf8'), name, { describeTool, contextKind });
  });
  const tokens = summarizeTokens(sessions);

  for (const s of tokens.sessions) log(`${s.session.padEnd(5)} ${fmt(s.total).padStart(8)} total  (fresh in ${fmt(s.input)}, cache write ${fmt(s.cacheWrite)}, cache read ${fmt(s.cacheRead)}, out ${fmt(s.output)})  $${(s.costUsd || 0).toFixed(2)}`);
  log(`all   ${fmt(tokens.total).padStart(8)} total`);
  for (const [k, v] of Object.entries(tokens.byKind).sort((a, b) => b[1].tokens - a[1].tokens)) log(`  ${k.padEnd(7)} ${String(v.count).padStart(4)} calls  ≈${fmt(v.tokens)}`);
  log(`Reading the code: ≈${fmt(tokens.understanding)} tokens over ${tokens.filesRead} file reads${tokens.graphSaved ? `; Plumbline saved ${fmt(tokens.graphSaved)}` : ''}`);

  const reportFile = join(outDir, 'report.json');
  if (existsSync(reportFile)) {
    const report = { ...JSON.parse(readFileSync(reportFile, 'utf8')), tokens };
    writeReports(outDir, report);
    log(`Added to ${join(outDir, 'report.md')}`);
  }
  // Append to the event log so an open dashboard picks the figures up.
  const ev = join(outDir, 'events.jsonl');
  if (existsSync(ev)) {
    const t = Date.now();
    const lines = [];
    for (const s of sessions) {
      lines.push({ t, type: 'usage', session: s.session, usage: s.usage });
      for (const [kind, v] of Object.entries(s.context)) lines.push({ t, type: 'toolresult', session: s.session, kind, tokens: v.tokens, count: v.count, saved: kind === 'graph' ? s.graphSaved : 0 });
    }
    appendFileSync(ev, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  }
}

/** In a terminal, keep the dashboard up for review; in CI, exit. */
function finish(dashboard, code = 0) {
  if (dashboard && process.stdout.isTTY && !process.env.CI) {
    log(`\nDashboard still open at ${dashboard.url}. Press Ctrl+C to exit.`);
    process.on('SIGINT', () => process.exit(code));
    return;
  }
  dashboard?.close();
  process.exit(code);
}

function openBrowser(url) {
  if (!process.stdout.isTTY || process.env.CI) return;
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
  try { spawn(cmd, [url], { stdio: 'ignore', detached: true, shell: process.platform === 'win32' }).unref(); } catch {}
}

function requireKey() {
  return loadKey() || die(`Not logged in. Get a key at ${API_URL}, then run: testthrough login <api-key>`);
}

function quote(args) {
  return args.map((a) => (/[\s"]/.test(a) ? JSON.stringify(a.length > 80 ? `${a.slice(0, 77)}...` : a) : a)).join(' ');
}

function repoName(cwd) {
  try { return JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')).name || basename(cwd); } catch { return basename(cwd); }
}

/** Keeps .testthrough/ (map, reports, screenshots, transcripts, MCP configs) out of git. */
function ignoreOutputDir(cwd) {
  if (!existsSync(join(cwd, '.git'))) return;
  const gi = join(cwd, '.gitignore');
  const current = existsSync(gi) ? readFileSync(gi, 'utf8') : '';
  if (!/^\.testthrough\/?$/m.test(current)) appendFileSync(gi, `${current && !current.endsWith('\n') ? '\n' : ''}.testthrough/\n`);
}

main().catch((e) => die(e.stack || e.message));
