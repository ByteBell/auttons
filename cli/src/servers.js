import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { execFile } from 'node:child_process';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { API_URL } from './config.js';
import { detectStartCommand } from './devserver.js';

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');   // the testthrough checkout, when run from it
const isLocal = (url) => { try { return /^(localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(url).hostname); } catch { return false; } };

/** What `testthrough servers` (or the map) found in the repository's code, or null before discovery. */
export function discoveredServers(repoDir) {
  const file = join(repoDir, '.testthrough', 'servers.json');
  if (!existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

/** Saves a discovery result: { servers: [...], foundAt, source }. */
export function saveDiscoveredServers(repoDir, servers, source) {
  const dir = join(repoDir, '.testthrough');
  mkdirSync(dir, { recursive: true });
  const clean = (Array.isArray(servers) ? servers : []).filter((s) => s && s.id).map((s) => ({ ...s, id: String(s.id).replace(/[^\w.-]/g, '-') }));
  writeFileSync(join(dir, 'servers.json'), JSON.stringify({ foundAt: new Date().toISOString(), source, servers: clean }, null, 2));
  return clean;
}

/**
 * Every server a run depends on, with what it is for and how it starts.
 *
 * The repository's own servers (frontend, backends, databases...) come from
 * discovery: a Claude Code session that reads the code and records where it
 * found each one (.testthrough/servers.json). testthrough adds its own API
 * (sign-up and keys) and the Plumbline graph when one is set up. A command
 * only ever comes from that discovery file, never from a web request.
 */
export function serverList({ repoDir, cfg = {}, runOptions = {} }) {
  const found = discoveredServers(repoDir);
  const discovered = found?.servers || [];
  const list = [];

  const localApi = isLocal(API_URL) && existsSync(join(PKG_ROOT, 'server', 'src', 'index.js'));
  list.push(normalize({
    id: 'api', name: 'testthrough API (sign-up and API keys)', kind: 'testthrough',
    role: 'Checks your API key and counts runs. Every run and trace calls it first, so nothing starts without it.',
    url: API_URL,
    command: localApi ? 'node server/src/index.js' : null, cwd: localApi ? PKG_ROOT : null,
    env: process.env.TESTTHROUGH_DB ? { TESTTHROUGH_DB: process.env.TESTTHROUGH_DB } : {},
    note: localApi ? 'Part of testthrough itself, not of this repository.' : 'Hosted: nothing to start here.',
    source: 'testthrough',
  }, PKG_ROOT));

  // The repository's servers, in start order (dependencies first).
  const frontend = discovered.find((s) => s.kind === 'frontend');
  for (const s of orderByDeps(discovered)) {
    if (s === frontend) continue;
    list.push(normalize({ ...s, source: 'code' }, repoDir));
  }
  // The app under test: the discovered frontend, unless a run was told otherwise.
  list.push(normalize({
    ...(frontend || {}),
    id: frontend?.id || 'app', name: frontend?.name || 'App under test (UI)', kind: 'frontend',
    role: frontend?.role || 'The UI the browser sessions click through.',
    // An explicit setting wins (and keeps its port), then what the code says, then what the last run used.
    url: cfg.url || frontend?.url || runOptions.url || null,
    command: cfg.start || frontend?.command || runOptions.start || detectStartCommand(repoDir) || null,
    cwd: cfg.start ? '.' : frontend?.command ? frontend.cwd || '.' : '.',
    fixedPort: !!(cfg.url || cfg.start),
    note: [frontend?.notes, 'A run starts it itself when it is not already up, and stops it at the end.'].filter(Boolean).join(' '),
    source: frontend ? 'code' : 'scripts',
  }, repoDir));

  const plumbUrl = process.env.PLUMBLINE_MCP_URL || cfg.plumbline?.url;
  if (plumbUrl) {
    list.push(normalize({
      id: 'plumbline', name: 'ByteBell Plumbline graph (MCP)', kind: 'remote',
      role: 'The code graph that graph-only runs explore instead of reading files.',
      url: plumbUrl, command: null, note: 'Remote: needs a token, nothing to start here.', source: 'testthrough',
    }, repoDir));
  }
  templatize(list);
  return list;
}

function orderByDeps(list) {
  const byId = new Map(list.map((s) => [s.id, s]));
  const out = [], seen = new Set();
  const visit = (s, depth = 0) => {
    if (!s || seen.has(s.id) || depth > 20) return;
    seen.add(s.id);
    for (const d of s.dependsOn || []) visit(byId.get(d), depth + 1);
    out.push(s);
  };
  list.forEach((s) => visit(s));
  return out;
}

// ---------------------------------------------------------------- ports
// The code says which port each server uses, how to change it, and who points at it.
// testthrough keeps the code's port when it is free, otherwise picks the next free one,
// rewires every server that points at it, and keeps that choice in .testthrough/ports.json
// so it does not change from one run to the next.

const portRe = (p) => new RegExp(`(?<![\\d])${p}(?![\\d])`, 'g');
const fill = (text, own, ports) => String(text)
  .replace(/\{port:([\w.-]+)\}/g, (m, id) => (ports[id] ?? m))
  .replace(/\{port\}/g, own ?? '{port}');

/** Marks ports in commands, env and URLs: this server's own as {port}, other servers' as {port:<id>}. */
function templatize(list) {
  const defaults = list.filter((s) => s.movable && s.defaultPort).map((s) => [s.id, s.defaultPort]);
  const mark = (text, self) => {
    if (typeof text !== 'string' || !text) return text;
    let out = text;
    for (const [id, p] of defaults) out = out.replace(portRe(p), id === self ? '{port}' : `{port:${id}}`);
    return out;
  };
  for (const s of list) {
    if (!s.movable) continue;
    s.commandTemplate = mark(s.commandTemplate, s.id);
    s.urlTemplate = mark(s.urlTemplate, s.id);
    s.envTemplate = Object.fromEntries(Object.entries(s.envTemplate).map(([k, v]) => [k, mark(String(v), s.id)]));
  }
}

const readPorts = (repoDir) => { try { return JSON.parse(readFileSync(join(repoDir, '.testthrough', 'ports.json'), 'utf8')); } catch { return {}; } };

/** Can this port be listened on right now (any interface)? */
function isFree(port) {
  return new Promise((done) => {
    const srv = createServer();
    srv.once('error', () => done(false));
    srv.listen({ port }, () => srv.close(() => done(true)));
  });
}

/**
 * Gives every server of the repository a port and fills its command, env and URL with it.
 * A port that is busy but answers like the server is the server itself, already running:
 * it is kept. A port held by another program is replaced by the next free one, if the
 * code says how to set the port; the reason is kept in `moved`.
 */
export async function resolveServers(list, repoDir) {
  const saved = readPorts(repoDir);
  const ports = {}, used = new Set();
  for (const s of list) {
    if (!s.movable || !s.defaultPort) continue;
    let port = saved[s.id]?.port ?? s.defaultPort;
    if (!saved[s.id] && !(await isFree(port))) {
      const answers = s.urlTemplate ? (await probe(fill(s.urlTemplate, port, ports))).up : s.kind === 'database' || s.kind === 'cache' || s.kind === 'queue';
      if (!answers && canSetPort(s)) {
        const owner = await portOwner(port);
        let p = port + 1;
        while (used.has(p) || !(await isFree(p))) p++;
        s.moved = { from: port, to: p, reason: owner ? `${owner.command} (pid ${owner.pid}) holds ${port}` : `${port} is in use` };
        port = p;
      }
    } else if (saved[s.id]?.moved) s.moved = saved[s.id].moved;
    ports[s.id] = port; used.add(port);
  }
  for (const s of list) {
    if (!s.movable) continue;
    const own = ports[s.id];
    let command = s.commandTemplate ? fill(s.commandTemplate, own, ports) : null;
    const env = Object.fromEntries(Object.entries(s.envTemplate).map(([k, v]) => [k, fill(v, own, ports)]));
    // The command has no port in it but the code says how to pass one: pass it when it differs.
    if (s.moved && command && !/\{port\}/.test(s.commandTemplate || '') && s.setPort) {
      if (/^env:/.test(s.setPort)) env[s.setPort.slice(4)] = String(own);
      else command += ` ${s.setPort} ${own}`;
    }
    Object.assign(s, { command, env, port: own ?? s.port, url: s.urlTemplate ? fill(s.urlTemplate, own, ports) : s.url });
  }
  const changed = Object.entries(ports).filter(([id, p]) => saved[id]?.port !== p || (list.find((x) => x.id === id)?.moved && !saved[id]?.moved));
  if (changed.length) {
    const next = { ...saved };
    for (const s of list) if (ports[s.id] !== undefined) next[s.id] = { port: ports[s.id], defaultPort: s.defaultPort, ...(s.moved ? { moved: s.moved } : {}) };
    mkdirSync(join(repoDir, '.testthrough'), { recursive: true });
    writeFileSync(join(repoDir, '.testthrough', 'ports.json'), JSON.stringify(next, null, 2));
  }
  return list;
}
const canSetPort = (s) => /\{port\}/.test(s.commandTemplate || '') || /\{port\}/.test(Object.values(s.envTemplate).join(' ')) || !!s.setPort;

function normalize(s, baseDir) {
  const noUrl = s.kind === 'database' || s.kind === 'cache' || s.kind === 'queue';
  const defaultPort = Number(s.defaultPort || s.port) || (() => { try { return Number(new URL(String(s.url).replace(/\{port[^}]*\}/g, '1')).port) || null; } catch { return null; } })();
  let url = s.url || (defaultPort ? `http://localhost:${defaultPort}` : null);
  if (url && !/\{port/.test(url)) { try { new URL(url); } catch { url = null; } }
  // The command runs inside cwd: drop a leading "cd <that folder> &&" that would repeat it.
  let command = s.command || null;
  const rel = String(s.cwd || '.').replace(/^\.\/?/, '').replace(/\/$/, '');
  if (command && rel) command = command.replace(new RegExp(`^cd\\s+(\\./)?${rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/?\\s*&&\\s*`), '');
  const env = s.env && typeof s.env === 'object' ? s.env : {};
  // Only the repository's own local servers get their port chosen by testthrough.
  const movable = (s.source || 'code') !== 'testthrough' && s.kind !== 'remote' && !s.fixedPort && (!url || isLocal(url.replace(/\{port[^}]*\}/g, '1')));
  return {
    id: String(s.id), name: s.name || s.id, kind: s.kind || 'other', role: s.role || '',
    url: noUrl || /\{port/.test(url || '') ? null : url,
    port: defaultPort,
    defaultPort, movable, setPort: s.setPort || null,
    commandTemplate: command, urlTemplate: noUrl ? null : url, envTemplate: { ...env },
    command: /\{port/.test(command || '') ? null : command,
    cwd: s.command ? resolve(baseDir, s.cwd || '.') : null,
    env,
    dependsOn: Array.isArray(s.dependsOn) ? s.dependsOn : [],
    required: s.required !== false,
    evidence: Array.isArray(s.evidence) ? s.evidence.slice(0, 8) : [],
    note: s.notes || s.note || null,
    source: s.source || 'code',
  };
}

/** Is it up? HTTP servers answer a request; a database or queue only has to accept a connection on its port. */
export async function check(s) {
  const st = await checkOnly(s);
  // Not answering, but the port is held: another program has it. Say which, never pick another port.
  if (st.up === false && s.port && (!s.url || /\/\/(localhost|127\.0\.0\.1)[:/]/.test(s.url))) {
    const owner = await portOwner(s.port);
    if (owner) return { ...st, blockedBy: owner, error: `port ${s.port} is held by ${owner.command} (pid ${owner.pid})` };
  }
  return st;
}
async function checkOnly(s) {
  if (s.url) return probe(s.url);
  if (!s.port) return { up: null };
  return new Promise((done) => {
    const sock = connect({ host: '127.0.0.1', port: s.port });
    const t0 = Date.now();
    const end = (r) => { sock.destroy(); done(r); };
    sock.setTimeout(1500, () => end({ up: false, error: 'no answer' }));
    sock.once('connect', () => end({ up: true, status: 'port open', ms: Date.now() - t0 }));
    sock.once('error', (e) => end({ up: false, error: e.code || e.message }));
  });
}

/** Is anything answering at this URL? Any HTTP response counts as up. */
export async function probe(url, timeoutMs = 1500) {
  if (!url) return { up: null };
  const t0 = Date.now();
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
    return { up: true, status: res.status, ms: Date.now() - t0 };
  } catch (e) {
    return { up: false, error: e.name === 'TimeoutError' ? 'no answer' : (e.cause?.code || e.message) };
  }
}

/**
 * Which program listens on a local port (macOS and Linux, via lsof): so a page can
 * say "port 8081 is answered by com.docker" instead of calling the app's backend up.
 */
export function portOwner(port) {
  if (!port || process.platform === 'win32') return Promise.resolve(null);
  return new Promise((done) => {
    execFile('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpc'], { timeout: 2000 }, (err, out) => {
      if (err || !out) return done(null);
      const pid = Number(out.match(/^p(\d+)/m)?.[1]);
      const command = out.match(/^c(.+)$/m)?.[1];
      done(pid ? { pid, command } : null);
    });
  });
}

/** For the page: env variable names only, so a secret value is never shown; no templates. */
export const publicView = ({ commandTemplate, urlTemplate, envTemplate, ...s }) => ({ ...s, env: Object.keys(s.env) });
