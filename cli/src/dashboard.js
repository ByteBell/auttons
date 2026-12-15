import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, openSync, readSync, closeSync, createReadStream, watch, mkdirSync, createWriteStream } from 'node:fs';
import { join, resolve, extname, sep, dirname } from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { repoUrl } from './tokens.js';
import { countFiles, LARGE_REPO_FILES } from './repo.js';
import { checkPlumbline } from './plumbline.js';
import { serverList, resolveServers, check, publicView, discoveredServers, portOwner } from './servers.js';
import { loadProjectConfig } from './config.js';
import { assignIssueIds, assignTraceIds, testIds, mapElementIds } from './issueids.js';
import { loadSchema, loadSeedLog, checkAgainstCode, readSqlite, databaseFile, compare, publicSeed, testAccount } from './data.js';

const PAGE = readFileSync(new URL('./dashboard.html', import.meta.url), 'utf8');
const CLI = fileURLToPath(new URL('../bin/testthrough.js', import.meta.url));
const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.json': 'application/json', '.md': 'text/markdown; charset=utf-8' };

// ByteBell's hosted code-graph MCP endpoint; PLUMBLINE_MCP_URL or TESTTHROUGH_GRAPH_URL override it.
const DEFAULT_GRAPH_URL = process.env.TESTTHROUGH_GRAPH_URL || 'https://bytebell.ai/mcp';
const RUNS = { local: '', graph: 'graph' };   // run name -> folder under .testthrough/

/** Tails one events.jsonl and fans its lines out to SSE clients. */
/** Gives each issue in an event its BUG-n (runs from before IDs existed get them here, from the same registry). */
function withIssueIds(dir, line) {
  if (!line.includes('"issues"')) return line;
  try {
    const e = JSON.parse(line);
    const list = e.type === 'batch.end' ? e.issues : e.type === 'run.end' ? e.report?.issues : null;
    if (!Array.isArray(list) || list.every((i) => i.id)) return line;
    assignIssueIds(dir, list);
    return JSON.stringify(e);
  } catch { return line; }
}

function createTail(dir) {
  const file = join(dir, 'events.jsonl');
  const artifacts = join(dir, 'artifacts');
  const clients = new Set();
  let history = [], offset = 0, partial = '', watcher = null;
  const seen = new Set();
  const push = (line) => { history.push(line); for (const res of clients) res.write(`data: ${line}\n\n`); };

  const poll = () => {
    if (!existsSync(file)) return;
    const size = statSync(file).size;
    if (size < offset) {   // a new run truncated the file
      offset = 0; partial = ''; history = []; seen.clear();
      for (const res of clients) res.write(`data: ${JSON.stringify({ type: 'reset' })}\n\n`);
    }
    if (size === offset) return;
    const fd = openSync(file, 'r');
    const buf = Buffer.alloc(size - offset);
    readSync(fd, buf, 0, buf.length, offset);
    closeSync(fd);
    offset = size;
    const lines = (partial + buf.toString('utf8')).split('\n');
    partial = lines.pop();
    for (const line of lines) if (line.trim()) push(withIssueIds(dir, line));
  };
  const watchArtifacts = () => {
    if (watcher || !existsSync(artifacts)) return;
    try {
      watcher = watch(artifacts, { recursive: true }, (_, name) => {
        if (!name || !/\.(png|jpe?g)$/i.test(name) || seen.has(name)) return;
        seen.add(name);
        push(JSON.stringify({ t: Date.now(), type: 'screenshot', path: name.split(sep).join('/') }));
      });
    } catch {}
  };
  const timers = [setInterval(poll, 250), setInterval(watchArtifacts, 1000)];
  poll();
  return {
    attach(req, res) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write(`data: ${JSON.stringify({ type: 'reset' })}\n\n`);
      for (const line of history) res.write(`data: ${line}\n\n`);
      clients.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 15000);
      req.on('close', () => { clients.delete(res); clearInterval(ping); });
    },
    events: () => history,
    close() { timers.forEach(clearInterval); watcher?.close(); for (const c of clients) c.end(); },
  };
}

const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };

/**
 * Is the run in this folder still going? A run.start without run.end is only live while its
 * process is: a run killed mid-way (a closed terminal, a crash) must not look like it is running.
 */
function runState(dir, tail) {
  const evs = tail.events();
  let start = null, ended = false;
  for (const l of evs) { if (l.includes('"type":"run.start"')) { try { start = JSON.parse(l); } catch {} ended = false; } else if (l.includes('"type":"run.end"')) ended = true; }
  if (!start) return 'none';
  if (ended) return 'finished';
  if (start.pid) { try { process.kill(start.pid, 0); return 'running'; } catch { return 'stopped'; } }
  try { return Date.now() - statSync(join(dir, 'events.jsonl')).mtimeMs < 10 * 60_000 ? 'running' : 'stopped'; } catch { return 'stopped'; }
}

/** The figures the Compare view shows for one run folder. */
function summarizeRun(dir, tail) {
  const evs = tail.events().map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const start = evs.find((e) => e.type === 'run.start');
  const end = evs.find((e) => e.type === 'run.end');
  const mapReady = evs.find((e) => e.type === 'map.ready');
  // While a run is going, the files on disk belong to the previous run: use live events only.
  const running = !!start && !end;
  const report = running ? null : readJson(join(dir, 'report.json'));
  const map = running ? mapReady?.map || null : readJson(join(dir, 'flowmap.json'));
  const phases = evs.filter((e) => e.type === 'phase');
  // Live token figures from events, so a run in progress compares too.
  const usage = {}; const kinds = {}; let saved = 0;
  for (const e of evs) {
    if (e.type === 'usage' || (e.type === 'session.end' && e.usage)) usage[e.session] = e.usage;
    if (e.type === 'toolresult') { const k = kinds[e.kind] ||= { tokens: 0, count: 0 }; k.tokens += e.tokens; k.count += e.count || 1; saved += e.saved || 0; }
  }
  const sum = Object.values(usage).reduce((a, u) => a + u.input + u.cacheWrite + u.cacheRead + u.output, 0);
  const mapEnd = phases.find((e) => e.name === 'app');
  const elements = map ? (map.pages || []).reduce((n, p) => n + (p.elements || []).length, 0) : null;
  return {
    exists: !!(start || report),
    running: !!start && !end,
    mode: report?.mode || start?.mode || null,
    fileCount: report?.fileCount ?? start?.fileCount ?? null,
    costUsd: report?.costUsd ?? evs.filter((e) => e.type === 'cost').pop()?.total ?? 0,
    tokens: report?.tokens || { total: sum, byKind: kinds, graphSaved: saved, understanding: ['read', 'search', 'graph'].reduce((n, k) => n + (kinds[k]?.tokens || 0), 0), filesRead: kinds.read?.count || 0 },
    map: map ? { pages: (map.pages || []).length, elements, flows: (map.flows || []).length } : null,
    mapSeconds: start && (mapReady || mapEnd) ? Math.round(((mapReady || mapEnd).t - start.t) / 1000) : null,
    totalSeconds: start ? Math.round(((end?.t || Date.now()) - start.t) / 1000) : null,
    coverage: report?.coverage || null,
    flows: report ? countBy(report.flows, 'status') : null,
    issues: report ? countBy(report.issues, 'severity') : null,
    issueTitles: report ? report.issues.map((i) => `[${i.severity}] ${i.title}`) : [],
  };
}
/** Saved trace results plus a trace run in progress: what each element did, and which are being tested now. */
function traceState(dir, childRunning) {
  const saved = readJson(join(dir, 'trace-results.json'))?.results || {};
  let evs = [];
  try { evs = readFileSync(join(dir, 'trace-events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch {}
  const done = evs.some((e) => e.type === 'trace.done' || e.type === 'error');
  const running = childRunning || (!done && evs.length > 0 && Date.now() - evs[evs.length - 1].t < 10 * 60_000);
  const ended = new Set(evs.filter((e) => e.type === 'trace.end').map((e) => e.batch));
  const pending = running ? evs.filter((e) => e.type === 'trace.start' && !ended.has(e.batch)).flatMap((e) => e.elements) : [];
  const queued = running ? evs.filter((e) => e.type === 'trace.start').length : 0;
  const live = {};
  if (!done) for (const e of evs) if (e.type === 'trace.end') for (const r of e.results || []) live[r.element] = r;
  const lastText = [...evs].reverse().find((e) => e.type === 'tool' || e.type === 'text');
  // What the latest trace did, step by step: shown live under the element being tested.
  const startAt = evs.map((e) => e.type).lastIndexOf('run.start');
  const steps = evs.slice(Math.max(0, startAt)).filter((e) => ['tool', 'text', 'trace.start', 'trace.end', 'phase', 'error'].includes(e.type)).slice(-120).map((e) => ({
    t: e.t, type: e.type, cat: e.cat || '', session: e.session || e.batch || '',
    text: String(e.type === 'trace.start' ? `Testing ${(e.elements || []).join(', ')}` : e.type === 'trace.end' ? `Finished ${(e.results || []).map((r) => `${r.element}: ${r.status}`).join(', ')}` : e.label || e.text || e.message || e.name || '').slice(0, 400),
  }));
  const lastRun = evs.slice(Math.max(0, startAt)).filter((e) => e.type === 'trace.start').flatMap((e) => e.elements || []);
  return {
    steps, lastRun,
    running, pending, queued, results: assignTraceIds(dir, { ...saved, ...live }),
    costUsd: evs.filter((e) => e.type === 'cost').pop()?.total || 0,
    activity: running && lastText ? (lastText.label || lastText.text || '').slice(0, 160) : '',
  };
}

/** The map session's tool calls with what each returned, from its transcript (written as it happens). */
function mapCalls(dir) {
  let lines = [];
  try { lines = readFileSync(join(dir, 'transcript-map.jsonl'), 'utf8').split('\n').filter(Boolean); } catch { return { calls: [] }; }
  const calls = [], byId = new Map();
  const text = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => x.text || '').join(' ') : '');
  for (const l of lines) {
    let e; try { e = JSON.parse(l); } catch { continue; }
    for (const b of Array.isArray(e.message?.content) ? e.message.content : []) {
      if (b.type === 'tool_use' && b.name !== 'ToolSearch') { const c = { id: b.id, tool: b.name, detail: JSON.stringify(b.input ?? {}).slice(0, 600), done: false }; calls.push(c); byId.set(b.id, c); }
      if (b.type === 'tool_result' && byId.has(b.tool_use_id)) {
        const c = byId.get(b.tool_use_id), t = text(b.content);
        Object.assign(c, { done: true, error: !!b.is_error, tokens: Math.round(t.length / 4), preview: t.replace(/\s+/g, ' ').trim().slice(0, 700) });
      }
    }
  }
  return { calls };
}

const countBy = (list = [], key) => list.reduce((m, x) => ((m[x[key]] = (m[x[key]] || 0) + 1), m), {});

/**
 * Serves the dashboard for one repository's .testthrough folder on localhost:
 * live events for each run, screenshots, a Compare view, and a button that
 * starts a graph-only run with a Plumbline token typed into the page.
 */
export function startDashboard({ outDir, port = 4800 }) {
  const root = resolve(outDir);
  const repoDir = dirname(root);
  const dirFor = (run) => join(root, RUNS[run] ?? '');
  const tails = Object.fromEntries(Object.keys(RUNS).map((r) => [r, createTail(dirFor(r))]));
  const nonce = randomBytes(16).toString('hex');   // only a page served by us knows it
  const page = PAGE.replace('__NONCE__', nonce);
  let info = null;
  let graphChild = null;

  async function startGraphRun(body) {
    if (graphChild) return [409, { error: 'A graph run is already going.' }];
    let url = String(body.url || DEFAULT_GRAPH_URL).trim();
    if (/\/\/kube\.mcp\.bytebell\.ai\b/.test(url)) url = DEFAULT_GRAPH_URL;   // the old default never answered
    const token = String(body.token || '').trim();
    const repo = String(body.repo || '').trim();
    if (!/^https?:\/\/[^\s]+$/.test(url)) return [400, { error: 'Enter the MCP URL, starting with https://' }];
    if (!token) return [400, { error: 'Enter your Plumbline MCP token.' }];
    const problem = await checkPlumbline({ url, token });
    if (problem) return [400, { error: problem }];
    const down = (await serverStatus()).servers.filter((s) => s.kind !== 'frontend' && s.kind !== 'remote' && s.required && s.up === false);
    if (down.length) return [409, { error: `The token works. Start ${down.map((s) => s.name).join(' and ')} first, then press start again.`, needsServers: down.map((s) => s.id) }];

    const opts = readJson(join(root, 'run-options.json')) || {};
    const args = [CLI, 'run', '--out', 'graph', '--graph-only', '--no-dashboard', '--fail-on', 'never'];
    const add = (flag, v) => { if (v !== null && v !== undefined && v !== '') args.push(flag, String(v)); };
    add('--start', opts.start); add('--url', opts.url); add('--parallel', opts.parallel);
    add('--max-budget', body.budget || opts.budget); add('--batch-size', opts.batchSize);
    add('--model', opts.model); add('--focus', opts.focus); add('--browser', opts.browser);

    const env = {
      ...process.env,
      PLUMBLINE_MCP_URL: url, PLUMBLINE_TOKEN: token,   // the token lives in this child's environment only
      ...(repo ? { PLUMBLINE_REPO: repo } : {}),
      ...(opts.credentials?.email ? { TESTTHROUGH_LOGIN_EMAIL: opts.credentials.email, TESTTHROUGH_LOGIN_PASSWORD: opts.credentials.password || '' } : {}),
    };
    mkdirSync(dirFor('graph'), { recursive: true });
    const logStream = createWriteStream(join(dirFor('graph'), 'cli.log'));
    graphChild = spawn(process.execPath, args, { cwd: repoDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    graphChild.stdout.pipe(logStream);
    graphChild.stderr.pipe(logStream);
    const early = await new Promise((done) => {   // a run that dies in its first seconds says why, here
      const t = setTimeout(() => done(null), 5000);
      graphChild.once('close', (code) => { clearTimeout(t); done(code); });
    });
    if (early !== null) {
      graphChild = null;   // nothing is running: the next start must not be refused
      let out = ''; try { out = readFileSync(join(dirFor('graph'), 'cli.log'), 'utf8'); } catch {}
      const lines = out.split('\n').filter(Boolean); const at = lines.findIndex((l) => /^testthrough:/.test(l));
      return [500, { error: (at >= 0 ? lines.slice(at) : lines.slice(-6)).join('\n').replace(/^testthrough:\s*/, '') || `The graph run stopped (exit ${early}).` }];
    }
    graphChild.on('close', () => { graphChild = null; });
    return [202, { ok: true }];
  }

  // ---------------------------------------------------------------- servers the run needs
  const procs = new Map();   // id -> { child, pid, startedAt, exit, log: [] } for servers started from this page
  // Each server with its port chosen (the code's own, or the next free one) and its command filled in.
  const servers = async () => {
    let cfg = {};
    try { cfg = loadProjectConfig(repoDir); } catch {}
    return resolveServers(serverList({ repoDir, cfg, runOptions: readJson(join(root, 'run-options.json')) || {} }), repoDir);
  };
  let discoverChild = null;
  async function serverStatus() {
    const found = discoveredServers(repoDir);
    const list = await Promise.all((await servers()).map(async (s) => {
      const p = procs.get(s.id);
      const st = await check(s);
      const local = s.port && (!s.url || /\/\/(localhost|127\.0\.0\.1)[:/]/.test(s.url));
      return {
        ...publicView(s), ...st,
        owner: st.up && local ? await portOwner(s.port) : null,   // who actually answers on that port
        managed: p ? { pid: p.pid, running: !!p.child, startedAt: p.startedAt, exit: p.exit, log: p.log.slice(-40) } : null,
      };
    }));
    let discoverLog = '';
    try { discoverLog = readFileSync(join(root, 'servers-discovery.log'), 'utf8').split('\n').filter(Boolean).slice(-4).join('\n'); } catch {}
    return { servers: list, discovered: found ? { at: found.foundAt, source: found.source, count: found.servers.length } : null, discovering: !!discoverChild, discoverLog };
  }
  /** Runs `testthrough servers`: a read-only Claude Code session that finds the servers in the code. */
  function discoverServers() {
    if (discoverChild) return [409, { error: 'Already looking.' }];
    const log = createWriteStream(join(root, 'servers-discovery.log'));
    discoverChild = spawn(process.execPath, [CLI, 'servers'], { cwd: repoDir, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    discoverChild.stdout.pipe(log); discoverChild.stderr.pipe(log);
    discoverChild.on('close', () => { discoverChild = null; });
    return [202, { ok: true }];
  }
  async function startServer(id) {
    const s = (await servers()).find((x) => x.id === id);
    if (!s) return [404, { error: 'No such server.' }];
    if (!s.command) return [400, { error: `${s.name} has no start command here.` }];
    if (procs.get(id)?.child) return [409, { error: 'Already started from this page.' }];
    const st = await check(s);
    if (st.up) return [409, { error: `Something already answers at ${s.url || `port ${s.port}`}.` }];
    if (st.blockedBy) return [409, { error: `Port ${s.port} is held by ${st.blockedBy.command} (pid ${st.blockedBy.pid}). ${s.name} needs that port, as its code says. Free the port first; testthrough will not move it to another one.` }];
    mkdirSync(join(root, 'servers'), { recursive: true });
    const file = createWriteStream(join(root, 'servers', `${id}.log`), { flags: 'a' });
    // The command is the user's own, from testthrough.config.json; run it as their npm scripts run.
    const child = spawn(s.command, { cwd: s.cwd, env: { ...process.env, ...s.env }, shell: true, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const rec = { child, pid: child.pid, startedAt: Date.now(), exit: null, log: [`$ ${s.command}`] };
    procs.set(id, rec);
    const onData = (d) => {
      file.write(d);
      for (const line of String(d).split('\n')) if (line.trim()) rec.log.push(line.slice(0, 400));
      if (rec.log.length > 300) rec.log.splice(0, rec.log.length - 300);
    };
    child.stdout.on('data', onData); child.stderr.on('data', onData);
    child.on('exit', (code, sig) => { rec.child = null; rec.exit = sig || code; rec.log.push(`[exited: ${sig || code}]`); file.end(); });
    child.on('error', (e) => { rec.log.push(`[could not start: ${e.message}]`); });
    return [202, { ok: true, pid: child.pid }];
  }
  function stopServer(id) {
    const p = procs.get(id);
    if (!p?.child) return [400, { error: 'Only servers started from this page can be stopped here.' }];
    try { process.kill(-p.pid, 'SIGTERM'); } catch { try { p.child.kill('SIGTERM'); } catch {} }
    return [202, { ok: true }];
  }
  const stopAll = () => { for (const p of procs.values()) if (p.child) { try { process.kill(-p.pid, 'SIGTERM'); } catch {} } };
  // Stop what this page started when the dashboard goes. Exit here only if nothing else (a run's own
  // cleanup of its dev server) is listening for the signal too.
  process.once('exit', stopAll);
  for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    process.on(sig, function onSig() { stopAll(); if (process.listenerCount(sig) === 1) process.exit(code); });
  }

  // ---------------------------------------------------------------- the database: schema from the code, rows from the file
  let dataChild = null, dataJob = null;
  async function dataStatus() {
    const schema = loadSchema(repoDir);
    let logTail = '';
    try { logTail = readFileSync(join(root, 'data-cli.log'), 'utf8').split('\n').filter(Boolean).slice(-6).join('\n'); } catch {}
    const base = { busy: dataChild ? dataJob : null, log: logTail, seedLog: loadSeedLog(repoDir), account: testAccount(repoDir)?.username || null };
    if (!schema) return { ...base, schema: null };
    const code = checkAgainstCode(repoDir, schema);
    const live = await readSqlite(databaseFile(repoDir, schema.database));
    const { dsn, ...db } = schema.database || {};
    return {
      ...base,
      schema: { database: { ...db, dsn: dsn ? String(dsn).replace(/\/\/([^:@/]+):[^@]*@/, '//$1:•••@') : undefined }, foundAt: schema.foundAt, tables: code.tables, summary: code.summary },
      live: live.error ? { error: live.error, file: live.file } : { file: live.file, tables: live.tables },
      compare: compare(code.tables, live.tables),
      seed: publicSeed(schema.seed),
    };
  }
  function startData(seed) {
    if (dataChild) return [409, { error: `Already ${dataJob}.` }];
    const args = [CLI, 'data', ...(seed ? ['--seed'] : [])];
    const out = createWriteStream(join(root, 'data-cli.log'));
    dataJob = seed ? 'adding dummy data' : 'reading the code';
    dataChild = spawn(process.execPath, args, { cwd: repoDir, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    dataChild.stdout.pipe(out); dataChild.stderr.pipe(out);
    dataChild.on('close', () => { dataChild = null; dataJob = null; });
    return [202, { ok: true }];
  }

  // T-n for every element of a run's map, recomputed only when flowmap.json changes.
  const testCache = {};
  function testsFor(dir) {
    const f = join(dir, 'flowmap.json');
    let m = 0; try { m = statSync(f).mtimeMs; } catch { return {}; }
    if (testCache[dir]?.m !== m) testCache[dir] = { m, ids: testIds(dir, mapElementIds(readJson(f))) };
    return testCache[dir].ids;
  }

  let traceChild = null, traceError = null;
  /** Starts `testthrough trace --ids ...` for elements picked on the Traces view (local-search runs only). */
  async function startTraceRun(body) {
    if (traceChild) return [409, { error: 'A trace is already running.' }];
    // Same check the CLI makes, done here so the page can say what is missing instead of a run that dies unseen.
    const down = (await serverStatus()).servers.filter((s) => s.kind !== 'frontend' && s.kind !== 'remote' && s.required && s.up === false);
    if (down.length) {
      return [409, { error: `Start ${down.length === 1 ? 'this server' : 'these servers'} first (Servers view):\n${down.map((s) => `  • ${s.name}${s.url ? ` (${s.url})` : ''}`).join('\n')}`, needsServers: down.map((s) => s.id) }];
    }
    traceError = null;
    // A run in progress is fine: the trace uses the app that run started, with its own browser and files.
    const liveApp = summarizeRun(dirFor('local'), tails.local).running
      ? tails.local.events().map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((e) => e?.type === 'app.ready').pop()?.url
      : null;
    const ids = (Array.isArray(body.ids) ? body.ids : []).map(String).filter((s) => /^[\w.:\-*/[\]$]+$/.test(s)).slice(0, 50);
    if (!ids.length) return [400, { error: 'Pick at least one element.' }];
    const opts = readJson(join(root, 'run-options.json')) || {};
    const budget = Math.min(50, Math.max(1, Number(body.budget) || Math.max(2, ids.length * 0.5)));
    const args = [CLI, 'trace', '--ids', ids.join(','), '--no-dashboard', '--fail-on', 'never', '--max-budget', String(budget)];
    if (body.headed) args.push('--headed');   // a visible Chrome window on this machine
    const add = (flag, v) => { if (v !== null && v !== undefined && v !== '') args.push(flag, String(v)); };
    add('--start', opts.start); add('--url', liveApp || opts.url); add('--model', opts.model); add('--browser', opts.browser);
    const env = { ...process.env, ...(opts.credentials?.email && !testAccount(repoDir) ? { TESTTHROUGH_LOGIN_EMAIL: opts.credentials.email, TESTTHROUGH_LOGIN_PASSWORD: opts.credentials.password || '' } : {}) };
    const logStream = createWriteStream(join(root, 'trace-cli.log'));
    traceChild = spawn(process.execPath, args, { cwd: repoDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    traceChild.stdout.pipe(logStream);
    traceChild.stderr.pipe(logStream);
    traceChild.on('close', (code) => {
      traceChild = null;
      if (code) {   // it stopped early: keep the reason it printed, for the Traces view
        let out = ''; try { out = readFileSync(join(root, 'trace-cli.log'), 'utf8'); } catch {}
        const lines = out.split('\n').filter(Boolean);
        const at = lines.findIndex((l) => /^testthrough:/.test(l));
        traceError = { at: Date.now(), ids, message: (at >= 0 ? lines.slice(at) : lines.slice(-8)).join('\n').replace(/^testthrough:\s*/, '') || `The trace stopped (exit ${code}).` };
      }
    });
    return [202, { ok: true, budget }];
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const run = RUNS[url.searchParams.get('run')] !== undefined ? url.searchParams.get('run') : 'local';
    const json = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

    if (url.pathname === '/') {   // read on every load, so a newer page shows without restarting (and stopping the servers it started)
      let html = page; try { html = readFileSync(new URL('./dashboard.html', import.meta.url), 'utf8').replace('__NONCE__', nonce); } catch {}
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(html);
    }
    if (url.pathname === '/events') return tails[run].attach(req, res);

    if (url.pathname === '/info') {
      info ||= { repoUrl: repoUrl(repoDir), fileCount: countFiles(repoDir), largeRepo: LARGE_REPO_FILES };
      return json(200, {
        ...info, defaultGraphUrl: process.env.PLUMBLINE_MCP_URL || DEFAULT_GRAPH_URL,
        defaultRepo: process.env.PLUMBLINE_REPO || (info.repoUrl ? info.repoUrl.split('/').pop() : ''),
        graphRunning: !!graphChild,
        runs: Object.fromEntries(Object.keys(RUNS).map((r) => [r, existsSync(join(dirFor(r), 'events.jsonl'))])),
        runState: Object.fromEntries(Object.keys(RUNS).map((r) => [r, runState(dirFor(r), tails[r])])),
      });
    }
    if (url.pathname === '/api/nonce') return json(200, { nonce });
    if (url.pathname === '/api/calls') return json(200, mapCalls(dirFor(run)));
    if (url.pathname === '/api/compare') {
      return json(200, Object.fromEntries(Object.keys(RUNS).map((r) => [r, summarizeRun(dirFor(r), tails[r])])));
    }
    if (url.pathname === '/api/trace') return json(200, { ...traceState(dirFor(run), run === 'local' && !!traceChild), tests: testsFor(dirFor(run)), error: run === 'local' && !traceChild ? traceError : null });
    if (url.pathname === '/api/servers' && req.method === 'GET') return json(200, await serverStatus());
    if (url.pathname === '/api/data' && req.method === 'GET') return json(200, await dataStatus());
    if ((url.pathname === '/api/data/discover' || url.pathname === '/api/data/seed') && req.method === 'POST') {
      if (req.headers['x-testthrough-nonce'] !== nonce) return json(403, { error: 'Open the dashboard page to do this.' });
      if (url.pathname.endsWith('/seed')) {   // the server it writes through must be up, else say so now
        const schema = loadSchema(repoDir);
        if (!schema?.seed) return json(400, { error: 'No dummy-data plan yet. Read the code first.' });
        const s = (await serverStatus()).servers.find((x) => x.id === schema.seed.server);
        if (s && s.up === false) return json(409, { error: `Start ${s.name} (${s.url}) first, in the Servers view.` });
      }
      const [status, out] = startData(url.pathname.endsWith('/seed'));
      return json(status, out);
    }
    if (url.pathname === '/api/servers/discover' && req.method === 'POST') {
      if (req.headers['x-testthrough-nonce'] !== nonce) return json(403, { error: 'Reload the dashboard and try again.' });
      const [status, out] = discoverServers();
      return json(status, out);
    }
    if ((url.pathname === '/api/servers/start' || url.pathname === '/api/servers/stop') && req.method === 'POST') {
      if (req.headers['x-testthrough-nonce'] !== nonce) return json(403, { error: 'Reload the dashboard and try again.' });
      let raw = '';
      for await (const c of req) { raw += c; if (raw.length > 1000) return json(413, { error: 'Too large' }); }
      let id;
      try { id = String(JSON.parse(raw || '{}').id || ''); } catch { return json(400, { error: 'Bad request' }); }
      const [status, out] = url.pathname.endsWith('start') ? await startServer(id) : stopServer(id);
      return json(status, out);
    }
    if ((url.pathname === '/api/graph-run' || url.pathname === '/api/trace-run') && req.method === 'POST') {
      // A custom header plus a page-only nonce: other websites cannot start a paid run here.
      if (req.headers['x-testthrough-nonce'] !== nonce) return json(403, { error: 'Reload the dashboard and try again.' });
      let raw = '';
      for await (const c of req) { raw += c; if (raw.length > 10_000) return json(413, { error: 'Too large' }); }
      let body;
      try { body = JSON.parse(raw || '{}'); } catch { return json(400, { error: 'Bad request' }); }
      const [status, out] = url.pathname === '/api/graph-run' ? await startGraphRun(body) : await startTraceRun(body);
      return json(status, out);
    }

    // Files under a run folder: screenshots, flowmap.json, report.json, report.md. Never the MCP configs or options.
    const m = url.pathname.match(/^\/(artifacts\/.+|flowmap\.json|report\.json|report\.md|trace-report\.md|trace-results\.json)$/);
    if (m) {
      const base = resolve(dirFor(run));
      const file = resolve(base, decodeURIComponent(m[1]));
      // Never the MCP configs, the run options or a saved login (session cookies).
      if (!file.startsWith(base + sep) || !existsSync(file) || /(mcp-.*|run-options|auth-state|state[^/]*)\.json$/.test(file)) { res.writeHead(404); return res.end(); }
      if (m[1] === 'report.json' || m[1] === 'trace-results.json') {   // with BUG-n on every issue
        const data = readJson(file);
        if (data?.issues) assignIssueIds(dirname(file), data.issues);
        if (data?.results) assignTraceIds(dirname(file), data.results);
        if (data) return json(200, data);
      }
      res.writeHead(200, { 'content-type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream' });
      return createReadStream(file).pipe(res);
    }
    res.writeHead(404);
    res.end();
  });

  // One fixed port. If a testthrough dashboard already has it, use that one (it shows the same runs);
  // if anything else has it, say so instead of quietly moving to another port.
  return new Promise((resolvePromise, reject) => {
    server.once('error', async (e) => {
      if (e.code !== 'EADDRINUSE') return reject(e);
      try {
        const r = await fetch(`http://127.0.0.1:${port}/info`, { signal: AbortSignal.timeout(1500) });
        const info = await r.json();
        if ('defaultGraphUrl' in info) {
          if (info.repoUrl && info.repoUrl !== repoUrl(repoDir)) return reject(new Error(`Port ${port} has the testthrough dashboard of another repository (${info.repoUrl}). Stop it, or use --port.`));
          return resolvePromise({ url: `http://localhost:${port}`, reused: true, close() {} });
        }
      } catch {}
      reject(new Error(`Port ${port} is taken by another program. Free it, or choose another port with --port.`));
    });
    server.listen(port, '127.0.0.1', () => resolvePromise({
      url: `http://localhost:${port}`,
      close: () => { Object.values(tails).forEach((t) => t.close()); graphChild?.kill(); traceChild?.kill(); discoverChild?.kill(); stopAll(); server.close(); },
    }));
  });
}
