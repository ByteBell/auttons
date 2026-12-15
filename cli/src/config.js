import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const DIR = join(homedir(), '.testthrough');
const FILE = join(DIR, 'credentials.json');

export const API_URL = (process.env.TESTTHROUGH_API_URL || 'http://localhost:8787').replace(/\/$/, '');

export function saveKey(apiKey) {
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  writeFileSync(FILE, JSON.stringify({ apiKey, apiUrl: API_URL }, null, 2), { mode: 0o600 });
  return FILE;
}

export function loadKey() {
  if (process.env.TESTTHROUGH_API_KEY) return process.env.TESTTHROUGH_API_KEY;
  if (!existsSync(FILE)) return null;
  try { return JSON.parse(readFileSync(FILE, 'utf8')).apiKey || null; } catch { return null; }
}

/** Optional per-repo settings in testthrough.config.json. */
export function loadProjectConfig(cwd) {
  const file = join(cwd, 'testthrough.config.json');
  if (!existsSync(file)) return {};
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch (e) {
    throw new Error(`Could not parse ${file}: ${e.message}`);
  }
}
