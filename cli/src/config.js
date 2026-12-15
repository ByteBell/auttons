import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

/** Optional per-repo settings in testthrough.config.json. */
export function loadProjectConfig(cwd) {
  const file = join(cwd, 'testthrough.config.json');
  if (!existsSync(file)) return {};
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch (e) {
    throw new Error(`Could not parse ${file}: ${e.message}`);
  }
}
