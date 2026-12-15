import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import {
  issueKey, rotateKey, userForKey, runsThisMonth, startRun, finishRun, listRuns, MONTHLY_RUN_LIMIT,
} from './db.js';

const PORT = Number(process.env.PORT || 8787);
const SIGNUP_HTML = readFileSync(new URL('./signup.html', import.meta.url), 'utf8');
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Very small in-memory rate limit for /api/register: 5 per IP per hour.
const registerHits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const hits = (registerHits.get(ip) || []).filter((t) => now - t < 3600_000);
  hits.push(now);
  registerHits.set(ip, hits);
  return hits.length > 5;
}

function send(res, status, body, type = 'application/json') {
  res.writeHead(status, {
    'content-type': type,
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'authorization, content-type',
  });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 1_000_000) throw new Error('body too large');
  }
  return raw ? JSON.parse(raw) : {};
}

function auth(req) {
  const header = req.headers.authorization || '';
  return userForKey(header.replace(/^Bearer\s+/i, '').trim());
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const route = `${req.method} ${url.pathname}`;
  try {
    if (req.method === 'OPTIONS') return send(res, 204, '');
    if (route === 'GET /' || route === 'GET /signup') return send(res, 200, SIGNUP_HTML, 'text/html; charset=utf-8');
    if (route === 'GET /health') return send(res, 200, { ok: true });

    if (route === 'POST /api/register') {
      if (rateLimited(req.socket.remoteAddress)) return send(res, 429, { error: 'Too many sign-ups from this address. Try again later.' });
      const { email } = await readJson(req);
      const clean = String(email || '').trim().toLowerCase();
      if (!EMAIL_RE.test(clean)) return send(res, 400, { error: 'Enter a valid email address.' });
      const apiKey = issueKey(clean);
      return send(res, 201, { apiKey, email: clean, monthlyRuns: MONTHLY_RUN_LIMIT });
    }

    // Everything below needs a valid key.
    const user = auth(req);
    if (!user) return send(res, 401, { error: 'Invalid or revoked API key.' });

    if (route === 'GET /api/me') {
      const used = runsThisMonth(user.id);
      return send(res, 200, { email: user.email, runsUsed: used, runsLimit: MONTHLY_RUN_LIMIT, runsRemaining: Math.max(0, MONTHLY_RUN_LIMIT - used) });
    }

    if (route === 'POST /api/keys/rotate') return send(res, 201, { apiKey: rotateKey(user) });

    if (route === 'POST /api/runs') {
      if (runsThisMonth(user.id) >= MONTHLY_RUN_LIMIT) return send(res, 402, { error: `Monthly limit of ${MONTHLY_RUN_LIMIT} runs reached.` });
      const { repo } = await readJson(req);
      return send(res, 201, { runId: startRun(user.id, String(repo || '').slice(0, 200)) });
    }

    const finish = route.match(/^POST \/api\/runs\/(\d+)\/finish$/);
    if (finish) {
      const changed = finishRun(user.id, Number(finish[1]), await readJson(req));
      return changed ? send(res, 200, { ok: true }) : send(res, 404, { error: 'Run not found.' });
    }

    if (route === 'GET /api/runs') return send(res, 200, { runs: listRuns(user.id) });

    return send(res, 404, { error: 'Not found' });
  } catch (err) {
    console.error(err);
    return send(res, 500, { error: 'Server error' });
  }
});

server.listen(PORT, () => console.log(`testthrough server on http://localhost:${PORT}`));
