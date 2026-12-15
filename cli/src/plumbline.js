/**
 * Plumbline is the code-graph MCP server used for repositories too large to
 * map with Grep alone. It is used whenever it is configured:
 *   env PLUMBLINE_MCP_URL + PLUMBLINE_TOKEN, or
 *   testthrough.config.json { "plumbline": { "url": "...", "repo": "name in the index" } }
 * The token is read from the environment only, never from the repo's config file.
 */
export const BYTEBELL_MCP_URL = 'https://bytebell.ai/mcp';
export function plumblineConfig(cfg = {}) {
  // A token alone is enough: the address defaults to ByteBell's MCP endpoint.
  const url = process.env.PLUMBLINE_MCP_URL || cfg.plumbline?.url || (process.env.PLUMBLINE_TOKEN ? BYTEBELL_MCP_URL : null);
  if (!url) return null;
  return {
    url,
    token: process.env.PLUMBLINE_TOKEN || null,
    repo: process.env.PLUMBLINE_REPO || cfg.plumbline?.repo || null,
  };
}

export function plumblineMcpEntry(p) {
  const entry = { type: 'http', url: p.url };
  if (p.token) entry.headers = { Authorization: `Bearer ${p.token}` };
  return entry;
}

/**
 * Sends an MCP initialize request so a dead server fails fast, before any Claude spend.
 * A connection that stalls (seen with bytebell.ai's IPv4/IPv6 Cloudflare addresses) is tried 3 times;
 * an answer from the server (a refused token, an error status) is final.
 */
export async function checkPlumbline(p) {
  let last = '';
  for (let attempt = 1; attempt <= 3; attempt++) {
    const r = await checkOnce(p);
    if (!r.network) return r.problem;
    last = r.problem;
    await new Promise((done) => setTimeout(done, 1000 * attempt));
  }
  return `${last} Tried 3 times.`;
}
async function checkOnce(p) {
  try {
    const res = await fetch(p.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(p.token ? { authorization: `Bearer ${p.token}` } : {}),
      },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'testthrough', version: '0.2.0' } },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 401 || res.status === 403) return { problem: `ByteBell refused the token (${res.status}). Check that it is your current MCP token (mcp_...).` };
    if (!res.ok) return { problem: `ByteBell answered ${res.status} at ${p.url}.` };
    return { problem: null };
  } catch (e) {
    return { network: true, problem: `Could not reach ByteBell at ${p.url} (${e.cause?.code || e.message}).` };
  }
}
