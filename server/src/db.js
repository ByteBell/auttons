import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const DB_PATH = process.env.TESTTHROUGH_DB || new URL('../data/testthrough.db', import.meta.url).pathname;
mkdirSync(dirname(DB_PATH), { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS api_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    key_hash TEXT NOT NULL UNIQUE,
    key_prefix TEXT NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_used_at TEXT
  );
  CREATE TABLE IF NOT EXISTS runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    repo TEXT,
    status TEXT NOT NULL DEFAULT 'started',
    flows_tested INTEGER,
    issues_found INTEGER,
    critical INTEGER,
    cost_usd REAL,
    summary TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    finished_at TEXT
  );
`);

// Columns added after the first release; ignore "duplicate column" on existing databases.
for (const col of ['mode TEXT', 'coverage INTEGER']) {
  try { db.exec(`ALTER TABLE runs ADD COLUMN ${col}`); } catch {}
}

export const MONTHLY_RUN_LIMIT = Number(process.env.TESTTHROUGH_MONTHLY_RUNS || 50);

const hash = (key) => createHash('sha256').update(key).digest('hex');

/** Creates the user if needed and issues a fresh key. Only the hash is stored. */
export function issueKey(email) {
  db.prepare('INSERT OR IGNORE INTO users (email) VALUES (?)').run(email);
  const user = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  const key = `tt_live_${randomBytes(24).toString('base64url')}`;
  db.prepare('INSERT INTO api_keys (user_id, key_hash, key_prefix) VALUES (?, ?, ?)')
    .run(user.id, hash(key), key.slice(0, 12));
  return key;
}

/** Revokes the key that made the request and issues a new one for the same user. */
export function rotateKey(user) {
  db.prepare('UPDATE api_keys SET revoked = 1 WHERE id = ?').run(user.key_id);
  return issueKey(user.email);
}

export function userForKey(key) {
  if (!key || !key.startsWith('tt_')) return null;
  const row = db.prepare(`
    SELECT u.id, u.email, k.id AS key_id FROM api_keys k
    JOIN users u ON u.id = k.user_id
    WHERE k.key_hash = ? AND k.revoked = 0
  `).get(hash(key));
  if (row) db.prepare(`UPDATE api_keys SET last_used_at = datetime('now') WHERE id = ?`).run(row.key_id);
  return row || null;
}

export function runsThisMonth(userId) {
  return db.prepare(`
    SELECT COUNT(*) AS n FROM runs
    WHERE user_id = ? AND created_at >= datetime('now', 'start of month')
  `).get(userId).n;
}

export function startRun(userId, repo) {
  return Number(db.prepare('INSERT INTO runs (user_id, repo) VALUES (?, ?)').run(userId, repo).lastInsertRowid);
}

export function finishRun(userId, runId, r) {
  return db.prepare(`
    UPDATE runs SET status = ?, flows_tested = ?, issues_found = ?, critical = ?,
      cost_usd = ?, summary = ?, mode = ?, coverage = ?, finished_at = datetime('now')
    WHERE id = ? AND user_id = ?
  `).run(
    String(r.status || 'finished'), r.flowsTested ?? null, r.issuesFound ?? null,
    r.critical ?? null, r.costUsd ?? null, String(r.summary || '').slice(0, 4000),
    r.mode ? String(r.mode).slice(0, 20) : null, r.coverage ?? null,
    runId, userId,
  ).changes;
}

export function listRuns(userId) {
  return db.prepare(`
    SELECT id, repo, status, mode, flows_tested, issues_found, critical, coverage, cost_usd, created_at, finished_at
    FROM runs WHERE user_id = ? ORDER BY id DESC LIMIT 50
  `).all(userId);
}
