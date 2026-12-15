/**
 * Plumbline is the code-graph MCP server used for repositories too large to
 * map with Grep alone. It is used whenever it is configured:
 *   env PLUMBLINE_MCP_URL + PLUMBLINE_TOKEN, or
 *   testthrough.config.json { "plumbline": { "url": "...", "repo": "name in the index" } }
 * The token is read from the environment only, never from the repo's config file.
 */
export function plumblineConfig(cfg = {}) {
  const url = process.env.PLUMBLINE_MCP_URL || cfg.plumbline?.url;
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

/** Sends an MCP initialize request so a dead server fails fast, before any Claude spend. */
export async function checkPlumbline(p) {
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
    if (res.status === 401 || res.status === 403) return `Plumbline refused the token (${res.status}). Check PLUMBLINE_TOKEN.`;
    if (!res.ok) return `Plumbline answered ${res.status} at ${p.url}.`;
    return null;
  } catch (e) {
    return `Could not reach Plumbline at ${p.url} (${e.cause?.code || e.message}).`;
  }
}
