import { API_URL } from './config.js';

async function call(path, key, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error(`Could not reach the testthrough server at ${API_URL}.`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Server returned ${res.status}`);
  return data;
}

export const me = (key) => call('/api/me', key);
export const rotateKey = (key) => call('/api/keys/rotate', key, { method: 'POST' });
export const startRun = (key, repo) => call('/api/runs', key, { method: 'POST', body: { repo } });
export const finishRun = (key, runId, body) =>
  call(`/api/runs/${runId}/finish`, key, { method: 'POST', body }).catch(() => {});
