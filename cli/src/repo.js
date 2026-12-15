import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.nuxt', '.svelte-kit', 'coverage', '.turbo', '.cache', 'vendor', '.testthrough']);

/** Files a code reader would have to cover: git-tracked files, else a walk that skips build output. */
export function countFiles(cwd) {
  const git = spawnSync('git', ['ls-files'], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (git.status === 0 && git.stdout.trim()) return git.stdout.trim().split('\n').length;
  let n = 0;
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) { if (!SKIP.has(e.name)) walk(join(dir, e.name)); } else n++;
      if (n > 200_000) return;
    }
  };
  walk(cwd);
  return n;
}

/** Above this many files, reading the repo with Grep alone stops covering every flow. */
export const LARGE_REPO_FILES = 2500;
