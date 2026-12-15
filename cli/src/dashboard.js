import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, openSync, readSync, closeSync, createReadStream, watch, mkdirSync, createWriteStream } from 'node:fs';
import { join, resolve, extname, sep, dirname } from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { repoUrl } from './tokens.js';
import { countFiles, LARGE_REPO_FILES } from './repo.js';
import { checkPlumbline } from './plumbline.js';

const PAGE = readFileSync(new URL('./dashboard.html', import.meta.url), 'utf8');
const CLI = fileURLToPath(new URL('../bin/testthrough.js', import.meta.url));
const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.json': 'application/json', '.md': 'text/markdown; charset=utf-8' };

// ByteBell's hosted code-graph MCP endpoint; PLUMBLINE_MCP_URL or TESTTHROUGH_GRAPH_URL override it.
const DEFAULT_GRAPH_URL = process.env.TESTTHROUGH_GRAPH_URL || 'https://kube.mcp.bytebell.ai/mcp';
const RUNS = { local: '', graph: 'graph' };   // run name -> folder under .testthrough/

/** Tails one events.jsonl and fans its lines out to SSE clients. */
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
    for (const line of lines) if (line.trim()) push(line);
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
  return {
    running, pending, queued, results: { ...saved, ...live },
    costUsd: evs.filter((e) => e.type === 'cost').pop()?.total || 0,
    activity: running && lastText ? (lastText.label || lastText.text || '').slice(0, 160) : '',
  };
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
    const url = String(body.url || DEFAULT_GRAPH_URL).trim();
    const token = String(body.token || '').trim();
    const repo = String(body.repo || '').trim();
    if (!/^https?:\/\/[^\s]+$/.test(url)) return [400, { error: 'Enter the MCP URL, starting with https://' }];
    if (!token) return [400, { error: 'Enter your Plumbline MCP token.' }];
    const problem = await checkPlumbline({ url, token });
    if (problem) return [400, { error: problem }];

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
    graphChild.on('close', () => { graphChild = null; });
    return [202, { ok: true }];
  }

  let traceChild = null;
  /** Starts `testthrough trace --ids ...` for elements picked on the Traces view (local-search runs only). */
  function startTraceRun(body) {
    if (traceChild) return [409, { error: 'A trace is already running.' }];
    // A run in progress is fine: the trace uses the app that run started, with its own browser and files.
    const liveApp = summarizeRun(dirFor('local'), tails.local).running
      ? tails.local.events().map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((e) => e?.type === 'app.ready').pop()?.url
      : null;
    const ids = (Array.isArray(body.ids) ? body.ids : []).map(String).filter((s) => /^[\w.:\-*/[\]$]+$/.test(s)).slice(0, 50);
    if (!ids.length) return [400, { error: 'Pick at least one element.' }];
    const opts = readJson(join(root, 'run-options.json')) || {};
    const budget = Math.min(50, Math.max(1, Number(body.budget) || Math.max(2, ids.length * 0.5)));
    const args = [CLI, 'trace', '--ids', ids.join(','), '--no-dashboard', '--fail-on', 'never', '--max-budget', String(budget)];
    const add = (flag, v) => { if (v !== null && v !== undefined && v !== '') args.push(flag, String(v)); };
    add('--start', opts.start); add('--url', liveApp || opts.url); add('--model', opts.model); add('--browser', opts.browser);
    const env = { ...process.env, ...(opts.credentials?.email ? { TESTTHROUGH_LOGIN_EMAIL: opts.credentials.email, TESTTHROUGH_LOGIN_PASSWORD: opts.credentials.password || '' } : {}) };
    const logStream = createWriteStream(join(root, 'trace-cli.log'));
    traceChild = spawn(process.execPath, args, { cwd: repoDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    traceChild.stdout.pipe(logStream);
    traceChild.stderr.pipe(logStream);
    traceChild.on('close', () => { traceChild = null; });
    return [202, { ok: true, budget }];
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const run = RUNS[url.searchParams.get('run')] !== undefined ? url.searchParams.get('run') : 'local';
    const json = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

    if (url.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(page); }
    if (url.pathname === '/events') return tails[run].attach(req, res);

    if (url.pathname === '/info') {
      info ||= { repoUrl: repoUrl(repoDir), fileCount: countFiles(repoDir), largeRepo: LARGE_REPO_FILES };
      return json(200, {
        ...info, defaultGraphUrl: process.env.PLUMBLINE_MCP_URL || DEFAULT_GRAPH_URL,
        defaultRepo: process.env.PLUMBLINE_REPO || (info.repoUrl ? info.repoUrl.split('/').pop() : ''),
        graphRunning: !!graphChild,
        runs: Object.fromEntries(Object.keys(RUNS).map((r) => [r, existsSync(join(dirFor(r), 'events.jsonl'))])),
      });
    }
    if (url.pathname === '/api/compare') {
      return json(200, Object.fromEntries(Object.keys(RUNS).map((r) => [r, summarizeRun(dirFor(r), tails[r])])));
    }
    if (url.pathname === '/api/trace') return json(200, traceState(dirFor(run), run === 'local' && !!traceChild));
    if ((url.pathname === '/api/graph-run' || url.pathname === '/api/trace-run') && req.method === 'POST') {
      // A custom header plus a page-only nonce: other websites cannot start a paid run here.
      if (req.headers['x-testthrough-nonce'] !== nonce) return json(403, { error: 'Reload the dashboard and try again.' });
      let raw = '';
      for await (const c of req) { raw += c; if (raw.length > 10_000) return json(413, { error: 'Too large' }); }
      let body;
      try { body = JSON.parse(raw || '{}'); } catch { return json(400, { error: 'Bad request' }); }
      const [status, out] = url.pathname === '/api/graph-run' ? await startGraphRun(body) : startTraceRun(body);
      return json(status, out);
    }

    // Files under a run folder: screenshots, flowmap.json, report.json, report.md. Never the MCP configs or options.
    const m = url.pathname.match(/^\/(artifacts\/.+|flowmap\.json|report\.json|report\.md|trace-report\.md|trace-results\.json)$/);
    if (m) {
      const base = resolve(dirFor(run));
      const file = resolve(base, decodeURIComponent(m[1]));
      if (!file.startsWith(base + sep) || !existsSync(file) || /(mcp-.*|run-options)\.json$/.test(file)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream' });
      return createReadStream(file).pipe(res);
    }
    res.writeHead(404);
    res.end();
  });

  return new Promise((resolvePromise, reject) => {
    const tryListen = (p) => {
      server.once('error', (e) => (e.code === 'EADDRINUSE' && p < port + 20 ? tryListen(p + 1) : reject(e)));
      server.listen(p, '127.0.0.1', () => resolvePromise({
        url: `http://localhost:${p}`,
        close: () => { Object.values(tails).forEach((t) => t.close()); graphChild?.kill(); traceChild?.kill(); server.close(); },
      }));
    };
    tryListen(port);
  });
}
