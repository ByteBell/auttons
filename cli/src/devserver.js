import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
const LOCAL_URL = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):\d+[^\s'"]*/;

function packageManager(cwd) {
  if (existsSync(join(cwd, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(join(cwd, 'yarn.lock'))) return 'yarn';
  if (existsSync(join(cwd, 'bun.lockb')) || existsSync(join(cwd, 'bun.lock'))) return 'bun';
  return 'npm';
}

/** Picks the command that starts the app: the one given, else the dev or start script. */
export function detectStartCommand(cwd) {
  const pkgFile = join(cwd, 'package.json');
  if (!existsSync(pkgFile)) return null;
  const scripts = JSON.parse(readFileSync(pkgFile, 'utf8')).scripts || {};
  const name = ['dev', 'start', 'serve', 'preview'].find((s) => scripts[s]);
  return name ? `${packageManager(cwd)} run ${name}` : null;
}

async function isUp(url) {
  try {
    const res = await fetch(url, { redirect: 'manual' });
    return res.status < 500;
  } catch { return false; }
}

/**
 * Starts the app's dev server and resolves with its URL once it answers.
 * The URL comes from --url when given, else from the server's own output.
 */
export async function startDevServer({ cwd, command, url, env = {}, timeoutMs = 120_000, log, onOutput }) {
  const child = spawn(command, { cwd, shell: true, detached: true, env: { ...process.env, ...env, BROWSER: 'none', FORCE_COLOR: '0' } });
  let found = url || null;
  let output = '';
  const onData = (buf) => {
    const text = buf.toString().replace(ANSI, '');
    output = (output + text).slice(-8000);
    onOutput?.(text);
    if (!found) {
      const m = text.match(LOCAL_URL);
      if (m) found = m[0].replace('0.0.0.0', 'localhost').replace(/[).,]+$/, '');
    }
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);

  const stop = () => {
    try { process.kill(-child.pid, 'SIGTERM'); } catch {}
  };

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`"${command}" exited with code ${child.exitCode} before the app was ready.\n${output.slice(-2000)}`);
    }
    if (found && await isUp(found)) {
      log?.(`App is up at ${found}`);
      return { url: found, stop };
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  stop();
  throw new Error(`The app did not answer within ${timeoutMs / 1000}s. Pass --url if it runs on a port it does not print.\n${output.slice(-2000)}`);
}

export { isUp };
