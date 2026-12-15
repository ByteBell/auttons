import { spawnSync } from 'node:child_process';

export const KIND_LABELS = {
  read: 'file reads', search: 'code searches', graph: 'graph queries',
  look: 'page snapshots', shot: 'screenshots', check: 'console/network checks', act: 'browser actions', other: 'other',
};

const total = (u) => u.input + u.cacheWrite + u.cacheRead + u.output;

/**
 * Sums the sessions of one run. "Understanding the code" is what reading the
 * repository cost in context: file reads + searches + graph queries. It is the
 * number to compare between a local-search run and a Plumbline run.
 */
export function summarizeTokens(sessions) {
  const sum = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  const byKind = {};
  let graphSaved = 0;
  const rows = sessions.map((s) => {
    for (const k in sum) sum[k] += s.usage?.[k] || 0;
    for (const [kind, v] of Object.entries(s.context || {})) {
      byKind[kind] ||= { tokens: 0, count: 0 };
      byKind[kind].tokens += v.tokens;
      byKind[kind].count += v.count;
    }
    graphSaved += s.graphSaved || 0;
    return { session: s.session, ...s.usage, total: total(s.usage), costUsd: s.costUsd, turns: s.turns };
  });
  const understanding = ['read', 'search', 'graph'].reduce((n, k) => n + (byKind[k]?.tokens || 0), 0);
  return {
    sessions: rows, ...sum, total: total(sum), byKind, graphSaved, understanding,
    filesRead: byKind.read?.count || 0,
  };
}

/**
 * Re-reads one saved transcript (.testthrough/transcript-*.jsonl, the raw
 * stream-json lines) and returns the same figures runClaude collects live.
 */
export function analyzeTranscript(text, session, { describeTool, contextKind }) {
  const usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  const context = {};
  const cats = new Map();
  const seen = new Set();
  let costUsd = 0, turns = 0, graphSaved = 0, final = null;
  for (const line of text.split('\n')) {
    let ev;
    try { ev = JSON.parse(line); } catch { continue; }
    if (ev.type === 'assistant') {
      const u = ev.message?.usage;
      if (u && ev.message.id && !seen.has(ev.message.id)) {
        seen.add(ev.message.id);
        usage.input += u.input_tokens || 0; usage.cacheWrite += u.cache_creation_input_tokens || 0;
        usage.cacheRead += u.cache_read_input_tokens || 0; usage.output += u.output_tokens || 0;
      }
      for (const b of ev.message?.content || []) if (b.type === 'tool_use') cats.set(b.id, b.name === 'ToolSearch' ? 'other' : describeTool(b.name, b.input).cat);
    } else if (ev.type === 'user') {
      for (const b of Array.isArray(ev.message?.content) ? ev.message.content : []) {
        if (b.type !== 'tool_result') continue;
        const kind = contextKind(cats.get(b.tool_use_id));
        let tokens = 0, body = '';
        if (typeof b.content === 'string') { tokens = Math.ceil(b.content.length / 4); body = b.content; }
        else for (const c of b.content || []) {
          if (c.type === 'image') tokens += 1600;
          else if (typeof c.text === 'string') { tokens += Math.ceil(c.text.length / 4); body += c.text; }
        }
        context[kind] ||= { tokens: 0, count: 0 };
        context[kind].tokens += tokens;
        context[kind].count++;
        if (kind === 'graph') {
          const m = body.slice(body.lastIndexOf('Plumbline')).match(/saved[^\d~]*~?\s*([\d.,]+)\s*([kKmM]?)\s*tokens/);
          if (m) graphSaved += Math.round(parseFloat(m[1].replace(/,/g, '')) * (/k/i.test(m[2]) ? 1e3 : /m/i.test(m[2]) ? 1e6 : 1));
        }
      }
    } else if (ev.type === 'result') {
      final = ev.usage; costUsd = ev.total_cost_usd || 0; turns = ev.num_turns || 0;
    }
  }
  if (final) Object.assign(usage, {
    input: final.input_tokens ?? usage.input, cacheWrite: final.cache_creation_input_tokens ?? usage.cacheWrite,
    cacheRead: final.cache_read_input_tokens ?? usage.cacheRead, output: final.output_tokens ?? usage.output,
  });
  return { session, usage, context, graphSaved, costUsd, turns };
}

export const fmt =(n) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));

/** The repository's GitHub (or other) URL, from the origin remote, as https. */
export function repoUrl(cwd) {
  const r = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd, encoding: 'utf8' });
  if (r.status !== 0) return null;
  const raw = r.stdout.trim();
  const ssh = raw.match(/^git@([^:]+):(.+?)(?:\.git)?$/);
  if (ssh) return `https://${ssh[1]}/${ssh[2]}`;
  return raw.replace(/\.git$/, '').replace(/^http:\/\//, 'https://').replace(/\/\/[^@/]+@/, '//');
}
