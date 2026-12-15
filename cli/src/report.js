import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assignIssueIds } from './issueids.js';

const ORDER = { critical: 0, major: 1, minor: 2 };
const bySeverity = (a, b) => (ORDER[a.severity] ?? 3) - (ORDER[b.severity] ?? 3);
const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function toMarkdown(r) {
  const issues = [...r.issues].sort(bySeverity);
  const count = (s) => issues.filter((i) => i.severity === s).length;
  const status = (s) => (s === 'pass' ? 'pass' : s === 'fail' ? '**fail**' : s);
  const lines = [
    '# testthrough report',
    '',
    `App: ${r.url}  `,
    `Date: ${r.date}  `,
    `Mode: ${r.mode === 'plumbline' ? `Plumbline code graph (${r.fileCount} files)` : `local code search (${r.fileCount} files)`}  `,
    `Claude Code cost: $${r.costUsd.toFixed(2)} over ${r.turns} turns in ${r.sessions} sessions`,
    '',
    `**${issues.length} issues**: ${count('critical')} critical, ${count('major')} major, ${count('minor')} minor.  `,
    `**Coverage**: ${r.coverage.exercised} of ${r.coverage.elements} mapped elements exercised (${r.coverage.percent}%).`,
    '',
    '## Flows',
    '',
    '| ID | Flow | Result | Notes |',
    '|---|---|---|---|',
    ...r.flows.map((f) => `| ${f.id} | ${cell(f.name)} | ${status(f.status)} | ${cell(f.notes)} |`),
    '',
    '## Issues',
    '',
  ];
  issues.forEach((i, n) => {
    lines.push(
      `### ${i.id ? `${i.id} · ` : `${n + 1}. `}[${i.severity}] ${i.title}`,
      '',
      `Type: ${i.type}. Flow: ${i.flow || 'n/a'}. Page: \`${i.page || 'n/a'}\`${i.element ? `. Element: \`${i.element}\`` : ''}`,
      '',
      'Steps to reproduce:',
      ...(i.stepsToReproduce || []).map((s, k) => `${k + 1}. ${s}`),
      '',
      `Expected: ${i.expected || ''}`,
      '',
      `Actual: ${i.actual || ''}`,
      '',
    );
    if (i.evidence) lines.push(`Evidence: ${i.evidence}`, '');
    if (i.frontendSource) lines.push(`Frontend: \`${i.frontendSource}\``, '');
    if (i.backendSource) lines.push(`Backend: \`${i.backendSource}\``, '');
  });
  if (!issues.length) lines.push('No issues found.', '');

  if (r.tokens) {
    const t = r.tokens;
    const f = (n) => (n || 0).toLocaleString('en-US');
    lines.push(
      '## Tokens',
      '',
      `${f(t.total)} tokens processed in total. Reading the code took about ${f(t.understanding)} tokens of context over ${t.filesRead} file reads${t.graphSaved ? `; Plumbline reported saving ${f(t.graphSaved)} tokens` : ''}.`,
      '',
      '| Session | Fresh input | Cache write | Cache read | Output | Total | Cost |',
      '|---|---:|---:|---:|---:|---:|---:|',
      ...t.sessions.map((s) => `| ${s.session} | ${f(s.input)} | ${f(s.cacheWrite)} | ${f(s.cacheRead)} | ${f(s.output)} | ${f(s.total)} | $${(s.costUsd || 0).toFixed(2)} |`),
      `| **All** | ${f(t.input)} | ${f(t.cacheWrite)} | ${f(t.cacheRead)} | ${f(t.output)} | **${f(t.total)}** | $${(r.costUsd || 0).toFixed(2)} |`,
      '',
      'Context added by tool results (estimated at ~4 characters per token):',
      '',
      '| Kind | Calls | Tokens |',
      '|---|---:|---:|',
      ...Object.entries(t.byKind).sort((a, b) => b[1].tokens - a[1].tokens).map(([k, v]) => `| ${k} | ${v.count} | ${f(v.tokens)} |`),
      '',
    );
  }

  const { missingOnPage, untested } = r.coverage;
  if (missingOnPage.length || untested.length) {
    lines.push('## Coverage gaps', '');
    if (missingOnPage.length) lines.push(`In the code but not found on the page: ${missingOnPage.map((x) => `\`${x}\``).join(', ')}`, '');
    if (untested.length) lines.push(`Mapped but not exercised: ${untested.map((x) => `\`${x}\``).join(', ')}`, '');
  }
  return lines.join('\n');
}

export function writeReports(outDir, report) {
  assignIssueIds(outDir, report.issues);   // BUG-n, the same across runs
  const json = join(outDir, 'report.json');
  const md = join(outDir, 'report.md');
  writeFileSync(json, JSON.stringify(report, null, 2));
  writeFileSync(md, toMarkdown(report));
  return { json, md };
}

export function printSummary(r, log) {
  const c = (s) => r.issues.filter((i) => i.severity === s).length;
  const n = (s) => r.flows.filter((f) => f.status === s).length;
  log('');
  log(`Flows: ${r.flows.length} (${n('pass')} pass, ${n('fail')} fail, ${n('blocked')} blocked, ${n('not run')} not run)`);
  log(`Coverage: ${r.coverage.exercised}/${r.coverage.elements} elements (${r.coverage.percent}%)`);
  log(`Issues: ${c('critical')} critical, ${c('major')} major, ${c('minor')} minor`);
  for (const i of [...r.issues].sort(bySeverity)) {
    log(`  ${i.id ? `${i.id} ` : ''}[${i.severity}] ${i.type}: ${i.title}${i.page ? ` (${i.page})` : ''}`);
  }
}
