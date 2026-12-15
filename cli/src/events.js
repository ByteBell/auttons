import { appendFileSync, writeFileSync } from 'node:fs';

/**
 * Every run appends its events, one JSON object per line, to
 * .testthrough/events.jsonl. The dashboard tails that file, so it works
 * in-process during a run and standalone (`testthrough dashboard`) after it.
 */
export function createEventLog(file) {
  writeFileSync(file, '');
  return {
    file,
    emit(type, data = {}) {
      try { appendFileSync(file, JSON.stringify({ t: Date.now(), type, ...data }) + '\n'); } catch {}
    },
  };
}

export const nullEvents = { emit() {} };
