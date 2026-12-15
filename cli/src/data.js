import { readFileSync, writeFileSync, existsSync, chmodSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes } from 'node:crypto';

/**
 * The app's database as its code describes it (.testthrough/schema.json, written by a read-only
 * Claude Code session), checked two ways before anyone trusts it:
 *   1. against the code: every table and column cites a file:line, and that line must name it;
 *   2. against the database itself, when it can be opened (SQLite, read-only).
 * Dummy data goes in through the app's own API (the seed plan), so the production code validates it.
 */
const DIR = '.testthrough';
const SCHEMA = 'schema.json', SEED_LOG = 'seed-log.json', ACCOUNT = 'test-account.json';
const SECRET = /pass|hash|secret|token|salt|api_?key|private/i;
const MAX_ROWS = 50;

const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
export const loadSchema = (repoDir) => readJson(join(repoDir, DIR, SCHEMA));
export const loadSeedLog = (repoDir) => readJson(join(repoDir, DIR, SEED_LOG));
export function saveSchema(repoDir, data, source = 'code') {
  writeFileSync(join(repoDir, DIR, SCHEMA), JSON.stringify({ ...data, foundAt: new Date().toISOString(), source }, null, 2));
}
/** The dummy account the seed created: tests sign in with it. Owner-only, never served. */
export function testAccount(repoDir) {
  const a = readJson(join(repoDir, DIR, ACCOUNT));
  return a?.username && a?.password ? a : null;
}

// ---------------------------------------------------------------- 1. checked against the code

const variants = (name) => {
  const n = String(name);
  const snake = n.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
  const camel = n.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
  return [...new Set([n, snake, camel, camel.charAt(0).toUpperCase() + camel.slice(1)])];
};
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Does the cited file:line (give or take 2 lines) name this table or column? */
export function citedLineNames(repoDir, ref, name) {
  const m = String(ref || '').match(/^(.+?):(\d+)(?:-(\d+))?$/);
  if (!m) return { ok: false, why: 'no file:line given' };
  const root = resolve(repoDir);
  const file = resolve(root, m[1]);
  if (!file.startsWith(root + sep)) return { ok: false, why: `${m[1]} is outside the repository` };
  if (!existsSync(file)) return { ok: false, why: `${m[1]} does not exist` };
  const lines = readFileSync(file, 'utf8').split('\n');
  const a = Number(m[2]), b = Number(m[3] || m[2]);
  if (a < 1 || a > lines.length) return { ok: false, why: `${m[1]} has ${lines.length} lines, not ${a}` };
  const near = lines.slice(Math.max(0, a - 3), Math.min(lines.length, b + 2)).join('\n');
  if (variants(name).some((v) => new RegExp(`(^|[^A-Za-z0-9_])${escRe(v)}([^A-Za-z0-9_]|$)`, 'i').test(near))) return { ok: true };
  return { ok: false, why: `${m[1]}:${a} does not mention "${name}"`, line: lines[a - 1]?.trim().slice(0, 160) };
}

export function checkAgainstCode(repoDir, schema) {
  const tables = (schema?.tables || []).map((t) => ({
    ...t,
    code: citedLineNames(repoDir, t.evidence, t.name),
    columns: (t.columns || []).map((c) => ({ ...c, code: citedLineNames(repoDir, c.evidence, c.name) })),
  }));
  const cols = tables.flatMap((t) => t.columns);
  return {
    tables,
    summary: {
      tables: tables.length, tablesOk: tables.filter((t) => t.code.ok).length,
      columns: cols.length, columnsOk: cols.filter((c) => c.code.ok).length,
    },
  };
}

// ---------------------------------------------------------------- 2. checked against the database

export function databaseFile(repoDir, db) {
  if (!db || db.engine !== 'sqlite' || !db.path) return null;
  const p = String(db.path).replace(/^~(?=\/|$)/, homedir());
  // The session sometimes gives "cwd" from a parent folder (examples/memos inside examples/memos):
  // use the first place the file really is, else the stated one.
  const tries = [resolve(repoDir, db.cwd || '.', p), resolve(repoDir, p)];
  return tries.find((f) => existsSync(f)) || tries[0];
}

const cell = (col, v) => {
  if (v === null || v === undefined) return null;
  if (SECRET.test(col)) return '•••';
  if (v instanceof Uint8Array) return `<${v.length} bytes>`;
  const s = typeof v === 'bigint' ? v.toString() : v;
  return typeof s === 'string' && s.length > 300 ? `${s.slice(0, 300)}…` : s;
};

/** Every table of a SQLite file, opened read-only: columns, foreign keys, row count and the newest rows. */
export async function readSqlite(file, { rows = true } = {}) {
  if (!file) return { error: 'Not a SQLite database, so testthrough cannot open it directly; the schema below is from the code only.' };
  if (!existsSync(file)) return { error: `No database file at ${file} yet. It is usually created when the backend first starts.`, file };
  const emit = process.emitWarning;
  process.emitWarning = () => {};   // node:sqlite prints an "experimental" warning on load
  let DatabaseSync;
  try { ({ DatabaseSync } = await import('node:sqlite')); } catch { return { error: 'This Node has no node:sqlite (Node 22.5+ needed).', file }; } finally { process.emitWarning = emit; }
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const q = (s) => `"${String(s).replace(/"/g, '""')}"`;
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
    const tables = names.map((name) => {
      const columns = db.prepare(`PRAGMA table_info(${q(name)})`).all().map((c) => ({ name: c.name, type: c.type, nullable: !c.notnull, primaryKey: !!c.pk, default: c.dflt_value }));
      const fks = db.prepare(`PRAGMA foreign_key_list(${q(name)})`).all();
      for (const f of fks) { const c = columns.find((x) => x.name === f.from); if (c) c.references = `${f.table}.${f.to}`; }
      const count = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${q(name)}`).get().n);
      let list = [];
      if (rows && count) {
        const hasRowid = (() => { try { db.prepare(`SELECT rowid FROM ${q(name)} LIMIT 1`).get(); return true; } catch { return false; } })();
        list = db.prepare(`SELECT * FROM ${q(name)} ${hasRowid ? 'ORDER BY rowid DESC' : ''} LIMIT ${MAX_ROWS}`).all()
          .map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, cell(k, v)])));
      }
      return { name, columns, count, rows: list };
    });
    return { file, tables };
  } catch (e) {
    return { error: `Could not read ${file}: ${e.message}`, file };
  } finally { try { db?.close(); } catch {} }
}

/** Where the code and the database disagree: tables or columns on one side only, and type differences. */
export function compare(codeTables, liveTables) {
  if (!liveTables) return null;
  const live = new Map(liveTables.map((t) => [t.name.toLowerCase(), t]));
  const code = new Map(codeTables.map((t) => [String(t.name).toLowerCase(), t]));
  const out = { onlyInCode: [], onlyInDb: [], columns: [] };
  for (const t of codeTables) {
    const l = live.get(String(t.name).toLowerCase());
    if (!l) { out.onlyInCode.push(t.name); continue; }
    const lc = new Map(l.columns.map((c) => [c.name.toLowerCase(), c]));
    const cc = new Set((t.columns || []).map((c) => String(c.name).toLowerCase()));
    for (const c of t.columns || []) {
      const d = lc.get(String(c.name).toLowerCase());
      if (!d) out.columns.push({ table: t.name, column: c.name, problem: 'in the code, not in the database' });
      else if (c.type && d.type && !sameType(c.type, d.type)) out.columns.push({ table: t.name, column: c.name, problem: `type: code says ${c.type}, database has ${d.type}` });
    }
    for (const d of l.columns) if (!cc.has(d.name.toLowerCase())) out.columns.push({ table: t.name, column: d.name, problem: 'in the database, not in the code' });
  }
  for (const l of liveTables) if (!code.has(l.name.toLowerCase())) out.onlyInDb.push(l.name);
  out.agrees = !out.onlyInCode.length && !out.onlyInDb.length && !out.columns.length;
  return out;
}
const sameType = (a, b) => {
  const k = (t) => String(t).toUpperCase().replace(/\(.*\)/, '').trim()
    .replace(/^(INT|BIGINT|SMALLINT|INTEGER|TINYINT|SERIAL|BIGSERIAL)$/, 'INTEGER')
    .replace(/^(VARCHAR|CHAR|TEXT|CHARACTER VARYING|STRING|CLOB)$/, 'TEXT')
    .replace(/^(BOOL|BOOLEAN)$/, 'BOOLEAN');
  return k(a) === k(b);
};

// ---------------------------------------------------------------- the seed plan, as shown before it runs

export function publicSeed(seed) {
  if (!seed) return null;
  const mask = (v) => JSON.parse(JSON.stringify(v ?? null).replace(/\{\{password\}\}/g, '<generated>'));
  return {
    server: seed.server, login: seed.login ? { username: seed.login.username } : null,
    steps: (seed.steps || []).map((s) => ({ name: s.name, method: s.method, path: s.path, body: mask(s.body), writes: s.writes || [], evidence: s.evidence })),
  };
}

// ---------------------------------------------------------------- running it

const isLocal = (u) => { try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(u).hostname); } catch { return false; } };
const fill = (v, vars) => {
  if (typeof v === 'string') return v.replace(/\{\{(\w+)\}\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m));
  if (Array.isArray(v)) return v.map((x) => fill(x, vars));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, vars)]));
  return v;
};
const dig = (o, path) => path.split('.').reduce((x, k) => (x == null ? x : x[k]), o);

/**
 * Sends the seed plan's requests, in order, to the local server only, and stops at the first failure.
 * Counts rows before and after (SQLite) so the page can say what each table gained.
 */
export async function runSeed({ repoDir, schema, baseUrl, log = () => {} }) {
  const seed = schema?.seed;
  if (!seed?.steps?.length) throw new Error('The schema has no seed plan. Run "testthrough data" again.');
  if (!baseUrl || !isLocal(baseUrl)) throw new Error(`Dummy data only goes to a local server; "${seed.server}" is at ${baseUrl || 'an unknown address'}.`);
  const file = databaseFile(repoDir, schema.database);
  const counts = async () => { const r = await readSqlite(file, { rows: false }); return r.tables ? Object.fromEntries(r.tables.map((t) => [t.name, t.count])) : null; };
  const before = await counts();
  const password = `${randomBytes(9).toString('base64url')}a1A`;
  const vars = { password };
  const secrets = new Set([password]);
  const jar = new Map();
  const steps = [];
  for (const s of seed.steps) {
    const method = String(s.method || 'GET').toUpperCase();
    if (method === 'DELETE') { steps.push({ name: s.name, method, path: s.path, skipped: 'deletes are never sent' }); continue; }
    if (!String(s.path || '').startsWith('/')) { steps.push({ name: s.name, method, path: s.path, ok: false, error: 'path must start with /' }); break; }
    const url = new URL(fill(s.path, vars), baseUrl).toString();
    const headers = { 'content-type': 'application/json', ...fill(s.headers || {}, vars) };
    if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const rec = { name: s.name, method, path: s.path, writes: s.writes || [] };
    log(`  ${method} ${s.path}  ${s.name}`);
    try {
      const r = await fetch(url, { method, headers, body: method === 'GET' || s.body === undefined ? undefined : JSON.stringify(fill(s.body, vars)), redirect: 'manual', signal: AbortSignal.timeout(20_000) });
      for (const c of r.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim()); }
      const text = await r.text();
      let json = null; try { json = JSON.parse(text); } catch {}
      for (const [name, from] of Object.entries(s.capture || {})) {
        const v = /^cookie:/.test(from) ? jar.get(from.slice(7)) : /^json:/.test(from) ? dig(json, from.slice(5)) : undefined;
        if (v !== undefined && v !== null) { vars[name] = v; secrets.add(String(v)); }
      }
      rec.status = r.status;
      rec.ok = Array.isArray(s.expect) && s.expect.length ? s.expect.includes(r.status) : r.status >= 200 && r.status < 300;
      let shown = text.slice(0, 400);
      for (const x of secrets) if (x.length > 3) shown = shown.split(x).join('•••');
      rec.response = shown;
    } catch (e) { rec.ok = false; rec.error = e.message; }
    steps.push(rec);
    if (!rec.ok) break;
  }
  const after = await counts();
  const added = before && after ? Object.fromEntries(Object.keys(after).map((t) => [t, after[t] - (before[t] || 0)]).filter(([, n]) => n)) : null;
  const accountMade = steps[0]?.ok && seed.login?.username;
  if (accountMade) {
    const f = join(repoDir, DIR, ACCOUNT);
    writeFileSync(f, JSON.stringify({ username: fill(seed.login.username, vars), password, createdAt: new Date().toISOString(), by: 'testthrough data --seed' }, null, 2));
    chmodSync(f, 0o600);
  }
  const result = { at: new Date().toISOString(), baseUrl, ok: steps.length > 0 && steps.every((s) => s.ok || s.skipped), steps, before, after, added, account: accountMade ? fill(seed.login.username, vars) : null };
  writeFileSync(join(repoDir, DIR, SEED_LOG), JSON.stringify(result, null, 2));
  return result;
}
