import { spawn, spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync , appendFileSync } from 'node:fs';
import { plumblineMcpEntry } from './plumbline.js';

export function claudeInstalled() {
  const r = spawnSync('claude', ['--version'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

/**
 * Writes one MCP config file for one Claude Code session.
 * playwright: { headed, browser, artifactsDir, storageState, saveLogin } gives it a browser;
 *   storageState starts it signed in (a saved login), saveLogin adds the tool that saves one.
 * plumbline: { url, token } gives it the code graph.
 */
export function writeMcpConfig(file, { playwright, plumbline }) {
  const servers = {};
  if (playwright) {
    mkdirSync(playwright.artifactsDir, { recursive: true });
    const args = ['-y', '@playwright/mcp@latest', '--isolated', '--output-dir', playwright.artifactsDir];
    if (!playwright.headed) args.push('--headless');
    if (playwright.browser) args.push('--browser', playwright.browser);
    if (playwright.storageState) args.push('--storage-state', playwright.storageState);
    if (playwright.saveLogin) args.push('--caps', 'storage');
    servers.playwright = { command: 'npx', args };
  }
  if (plumbline) servers.plumbline = plumblineMcpEntry(plumbline);
  // The file can hold the Plumbline token: readable by the owner only.
  writeFileSync(file, JSON.stringify({ mcpServers: servers }, null, 2), { mode: 0o600 });
  return file;
}

export function claudeArgs({ mcpConfig, system, browser, plumbline, graphOnly, model, maxBudgetUsd }) {
  // Graph-only: the code is explored through Plumbline alone, no local file tools.
  const allowed = graphOnly ? [] : ['Read', 'Glob', 'Grep'];
  if (browser) allowed.push('mcp__playwright');
  if (plumbline) allowed.push('mcp__plumbline');
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--mcp-config', mcpConfig,
    '--strict-mcp-config',            // only the servers above, not the user's own MCP servers
    '--permission-mode', 'dontAsk',   // headless: anything not allowed is denied, never prompted
    '--allowedTools', allowed.join(' '),
    '--disallowedTools', `Bash Write Edit NotebookEdit WebFetch WebSearch Agent${graphOnly ? ' Read Glob Grep LS' : ''}`,
    '--append-system-prompt', system,
  ];
  if (model) args.push('--model', model);
  if (maxBudgetUsd) args.push('--max-budget-usd', Number(maxBudgetUsd).toFixed(2));
  return args;
}

/** Turns a tool call into { cat, label, path? } for the console and the dashboard. */
export function describeTool(name, input = {}) {
  const ref = input.element || input.target || input.ref || '';
  if (name.startsWith('mcp__plumbline__')) {
    const tool = name.slice('mcp__plumbline__'.length);
    const what = input.query || input.path || input.relativePath || input.qualifiedName || input.module || input.pattern || '';
    return { cat: 'graph', label: `graph ${tool}${what ? ` ${String(what).slice(0, 80)}` : ''}` };
  }
  const short = name.replace(/^mcp__playwright__browser_/, '');
  switch (short) {
    case 'navigate': return { cat: 'nav', label: `open ${input.url}` };
    case 'navigate_back': return { cat: 'nav', label: 'go back' };
    case 'click': return { cat: 'click', label: `click ${ref}` };
    case 'hover': return { cat: 'click', label: `hover ${ref}` };
    case 'type': return { cat: 'type', label: `type "${String(input.text ?? '').slice(0, 40)}" into ${ref}` };
    case 'press_key': return { cat: 'type', label: `press ${input.key}` };
    case 'fill_form': return { cat: 'type', label: `fill form (${(input.fields || []).length} fields)` };
    case 'select_option': return { cat: 'click', label: `select ${(input.values || []).join(', ')} in ${ref}` };
    case 'snapshot': return { cat: 'look', label: 'look at page' };
    case 'take_screenshot': return { cat: 'shot', label: 'screenshot' };
    case 'console_messages': return { cat: 'check', label: 'check console' };
    case 'network_requests': return { cat: 'check', label: 'check network' };
    case 'Read': return { cat: 'read', label: `read ${input.file_path}`, path: input.file_path };
    case 'Glob': return { cat: 'search', label: `find ${input.pattern}` };
    case 'Grep': return { cat: 'search', label: `search "${input.pattern}"${input.path ? ` in ${input.path}` : ''}` };
    default: return { cat: 'other', label: short };
  }
}

/**
 * Runs one headless Claude Code session and streams progress lines.
 * Resolves with the final text, cost and turn count from the result event.
 */
// A tool result's size in tokens, estimated: ~4 characters per token for text,
// a flat ~1,600 for an image (a screenshot at Claude's default scaling).
const IMAGE_TOKENS = 1600;
function resultTokens(content) {
  if (typeof content === 'string') return { tokens: Math.ceil(content.length / 4), text: content };
  let tokens = 0;
  let text = '';
  for (const c of content || []) {
    if (c.type === 'image') tokens += IMAGE_TOKENS;
    else if (typeof c.text === 'string') { tokens += Math.ceil(c.text.length / 4); text += c.text; }
  }
  return { tokens, text };
}
// Plumbline ends many results with "── Plumbline ──" and the tokens it saved; read that number, never guess it.
function plumblineSaved(text) {
  const tail = text.slice(text.lastIndexOf('Plumbline'));
  const m = tail.match(/saved[^\d~]*~?\s*([\d.,]+)\s*([kKmM]?)\s*tokens/);
  if (!m) return 0;
  const n = parseFloat(m[1].replace(/,/g, ''));
  return Math.round(n * (/k/i.test(m[2]) ? 1e3 : /m/i.test(m[2]) ? 1e6 : 1));
}

const CONTEXT_KINDS = { read: 'file reads', search: 'code searches', graph: 'graph queries', look: 'page snapshots', shot: 'screenshots', check: 'console/network checks' };
export const contextKind = (cat) => (CONTEXT_KINDS[cat] ? cat : ['click', 'type', 'nav'].includes(cat) ? 'act' : 'other');

export function runClaude({ cwd, prompt, args, log, prefix = '', transcriptFile, session = 'claude', events }) {
  const emit = (type, data) => events?.emit(type, { session, ...data });
  emit('session.start');
  return new Promise((resolve, reject) => {
    const child = spawn('claude', args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    const transcript = [];
    if (transcriptFile) writeFileSync(transcriptFile, '');   // written as it happens, so a dashboard can show results live
    let buffer = '';
    let result = null;
    let stderr = '';
    const toolCats = new Map();       // tool_use_id -> category
    const seenMessages = new Set();   // usage repeats on every block of one message
    const usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
    const context = {};               // kind -> { tokens, count }
    let graphSaved = 0;

    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        transcript.push(line);
        if (transcriptFile) appendFileSync(transcriptFile, line + '\n');
        let ev;
        try { ev = JSON.parse(line); } catch { continue; }
        if (ev.type === 'assistant') {
          const u = ev.message?.usage;
          if (u && ev.message.id && !seenMessages.has(ev.message.id)) {
            seenMessages.add(ev.message.id);
            const step = {
              input: u.input_tokens || 0, cacheWrite: u.cache_creation_input_tokens || 0,
              cacheRead: u.cache_read_input_tokens || 0, output: u.output_tokens || 0,
            };
            for (const k in step) usage[k] += step[k];
            emit('usage', { usage: { ...usage } });
          }
          for (const b of ev.message?.content || []) {
            if (b.type === 'tool_use') toolCats.set(b.id, b.name === 'ToolSearch' ? 'other' : describeTool(b.name, b.input).cat);
            if (b.type === 'tool_use' && b.name !== 'ToolSearch') {
              const d = describeTool(b.name, b.input);
              log(`  ${prefix}→ ${d.label}`);
              emit('tool', { ...d, id: b.id, tool: b.name, detail: JSON.stringify(b.input ?? {}).slice(0, 400) });
            } else if (b.type === 'text' && b.text?.trim()) {
              // Claude's narration; the final message carries the JSON, so trim it out.
              const text = b.text.replace(/<testthrough-(flowmap|report)>[\s\S]*$/, '').trim();
              if (text) emit('text', { text: text.slice(0, 600) });
            }
          }
        } else if (ev.type === 'user') {
          for (const b of Array.isArray(ev.message?.content) ? ev.message.content : []) {
            if (b.type !== 'tool_result') continue;
            const kind = contextKind(toolCats.get(b.tool_use_id));
            const { tokens, text } = resultTokens(b.content);
            context[kind] ||= { tokens: 0, count: 0 };
            context[kind].tokens += tokens;
            context[kind].count++;
            const saved = kind === 'graph' ? plumblineSaved(text) : 0;
            graphSaved += saved;
            // A short excerpt of what came back, so the dashboard can show each call next to its answer.
            const preview = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 700);
            emit('toolresult', { kind, tokens, saved, id: b.tool_use_id, error: !!b.is_error, preview });
          }
        } else if (ev.type === 'result') {
          result = ev;
        }
      }
    });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('error', reject);
    child.on('close', (code) => {
      // (the transcript was appended line by line above)
      if (!result) {
        emit('error', { message: `Claude Code exited (${code}) without a result. ${stderr.slice(-300)}` });
        return reject(new Error(`Claude Code exited (${code}) without a result.\n${stderr.slice(-2000)}`));
      }
      // The result event's usage is the authoritative total; fall back to the per-message sum.
      const ru = result.usage;
      if (ru) Object.assign(usage, {
        input: ru.input_tokens ?? usage.input, cacheWrite: ru.cache_creation_input_tokens ?? usage.cacheWrite,
        cacheRead: ru.cache_read_input_tokens ?? usage.cacheRead, output: ru.output_tokens ?? usage.output,
      });
      emit('session.end', { costUsd: result.total_cost_usd ?? 0, turns: result.num_turns ?? 0, usage, context, graphSaved });
      resolve({
        session, usage, context, graphSaved,
        text: result.result || '',
        isError: !!result.is_error,
        subtype: result.subtype,
        costUsd: result.total_cost_usd ?? 0,
        turns: result.num_turns ?? 0,
      });
    });
    child.stdin.end(prompt);   // prompt via stdin: no argument-length limits
  });
}
