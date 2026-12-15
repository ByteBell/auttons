import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { issueKey } from './flows.js';

/**
 * Stable IDs for issues (BUG-1, BUG-2, ...), one registry per repository's .testthrough folder.
 * The same bug keeps its ID across runs, retries and element traces, so it can be tracked:
 * a run's issue is matched on the failing request / error (issueKey), a trace failure on its element,
 * and a trace failure on an element a run already blamed takes that issue's ID.
 */
const FILE = 'issue-ids.json';
const ID = /^BUG-\d+$/;

function load(dir) {
  try { const r = JSON.parse(readFileSync(join(dir, FILE), 'utf8')); return { next: r.next || 1, keys: r.keys || {}, elements: r.elements || {} }; }
  catch { return { next: 1, keys: {}, elements: {} }; }
}
function save(dir, reg, name = FILE) {
  if (existsSync(dir)) writeFileSync(join(dir, name), JSON.stringify(reg, null, 2));
}
function take(reg, key, element, have) {
  let id = reg.keys[key] || (have && ID.test(have) ? have : null);
  // A run issue on an element a trace failed first: the same bug, so the trace's ID (once).
  if (!id && element && !key.startsWith('trace|')) {
    const t = reg.keys[`trace|${element}`];
    if (t && !Object.entries(reg.keys).some(([k, v]) => v === t && !k.startsWith('trace|'))) id = t;
  }
  if (!id) id = `BUG-${reg.next++}`;
  reg.keys[key] = id;
  if (element && !reg.elements[element]) reg.elements[element] = id;
  const n = Number(id.slice(4));
  if (n >= reg.next) reg.next = n + 1;
  return id;
}

/** Sets `id` on each issue of a run (in place) and returns the list. */
export function assignIssueIds(dir, issues = []) {
  const reg = load(dir);
  const before = JSON.stringify(reg);
  for (const i of issues) i.id = take(reg, issueKey(i), i.element, i.id);
  if (JSON.stringify(reg) !== before) save(dir, reg);
  return issues;
}

/** Sets `id` on each failed element-trace result ({ element: result }, in place) and returns it. */
export function assignTraceIds(dir, results = {}) {
  const reg = load(dir);
  const before = JSON.stringify(reg);
  for (const r of Object.values(results)) {
    if (r?.status !== 'fail' || !r.element) continue;
    const key = `trace|${r.element}`;
    if (!reg.keys[key] && reg.elements[r.element]) reg.keys[key] = reg.elements[r.element];   // the run's issue on this element
    r.id = take(reg, key, r.element, r.id);
  }
  if (JSON.stringify(reg) !== before) save(dir, reg);
  return results;
}

// ---------------------------------------------------------------- tests: one stable T-n per map element

const TESTS = 'test-ids.json';

/** Element ids of a saved flow map, in map order. */
export function mapElementIds(map) {
  return (map?.pages || []).flatMap((p) => (p.elements || []).map((e) => e.id)).filter(Boolean);
}

/** { elementId: "T-n" } for every element; new elements get the next number, old ones keep theirs. */
export function testIds(dir, elementIds = []) {
  let reg;
  try { reg = JSON.parse(readFileSync(join(dir, TESTS), 'utf8')); } catch { reg = { next: 1, ids: {} }; }
  let changed = false;
  for (const id of elementIds) if (!reg.ids[id]) { reg.ids[id] = `T-${reg.next++}`; changed = true; }
  if (changed) save(dir, reg, TESTS);
  return reg.ids;
}

/** A T-n (any case) to its element id, or the input unchanged. */
export function fromTestId(dir, ref, elementIds = []) {
  if (!/^T-\d+$/i.test(String(ref))) return ref;
  const ids = testIds(dir, elementIds);
  return Object.keys(ids).find((k) => ids[k].toUpperCase() === String(ref).toUpperCase()) || ref;
}
