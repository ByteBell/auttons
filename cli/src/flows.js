/** Cleans a flow map from the mapper and makes sure every element belongs to a flow. */
export function normalizeMap(map) {
  map.app ||= {};
  map.pages = Array.isArray(map.pages) ? map.pages : [];
  map.flows = Array.isArray(map.flows) ? map.flows : [];

  const elements = new Map();
  for (const page of map.pages) {
    for (const el of page.elements || []) {
      if (!el.id || elements.has(el.id)) continue;
      elements.set(el.id, { ...el, page: page.route, requiresAuth: page.requiresAuth });
    }
  }

  // Drop references to unknown elements; give orphan elements a flow of their own.
  const covered = new Set();
  for (const f of map.flows) {
    f.elements = (f.elements || []).filter((id) => elements.has(id));
    f.elements.forEach((id) => covered.add(id));
    f.priority ||= 2;
  }
  const orphansByPage = new Map();
  for (const [id, el] of elements) {
    if (covered.has(id)) continue;
    if (!orphansByPage.has(el.page)) orphansByPage.set(el.page, []);
    orphansByPage.get(el.page).push(id);
  }
  let n = 0;
  for (const [route, ids] of orphansByPage) {
    map.flows.push({
      id: `X${String(++n).padStart(2, '0')}`,
      name: `Every other element on ${route}`,
      priority: 3,
      requiresAuth: !!elements.get(ids[0]).requiresAuth,
      startRoute: route === '*' ? '/' : route,
      steps: ['Click or use each listed element once and check it does what "expected" says'],
      elements: ids,
    });
  }
  map.flows.sort((a, b) => a.priority - b.priority);
  return { map, elements };
}

/** Splits flows into batches; each batch gets the full element records it needs. */
export function batchFlows(map, elements, size) {
  const batches = [];
  for (let i = 0; i < map.flows.length; i += size) {
    const flows = map.flows.slice(i, i + size);
    const ids = new Set(flows.flatMap((f) => f.elements));
    batches.push({ flows, elements: [...ids].map((id) => elements.get(id)) });
  }
  return batches;
}

/**
 * Two batches that hit the same bug word their titles differently, so issues
 * are matched on their evidence: the failing request (method, path, status)
 * or the console error text, without host, line numbers or ids.
 */
export function issueKey(i) {
  const ev = String(i.evidence || '');
  const req = ev.match(/\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(?:https?:\/\/[^/\s]+)?(\/[^\s?#;,]*)[^\n]*?(?:->|→|returned|status)\s*(\d{3})/i);
  if (req) return `req|${req[1].toUpperCase()}|${req[2].replace(/\/\d+(?=\/|$)/g, '/:id')}|${req[3]}`;
  const err = ev.match(/((?:Uncaught\s+)?[A-Z][A-Za-z]*Error:[^\n(]*)/);
  if (err) return `err|${err[1].replace(/^Uncaught\s+/, '').trim().toLowerCase()}`;
  return `title|${i.type}|${i.element || ''}|${String(i.title || '').toLowerCase()}`;
}

/** Joins the batch reports into one report with coverage against the map. */
export function mergeReports(map, elements, batchReports) {
  const flowById = new Map(map.flows.map((f) => [f.id, f]));
  const flows = [];
  const issues = [];
  const exercised = new Set();
  const missing = new Set();
  const seen = new Set();

  for (const r of batchReports) {
    for (const f of r.flows || []) {
      // Running out of budget is not "blocked": the app never stopped the test.
      const status = f.status === 'blocked' && /budget|ran out|not (run|tested)/i.test(f.notes || '') ? 'not run' : f.status;
      flows.push({ ...flowById.get(f.id), ...f, status });
    }
    for (const id of r.elementsExercised || []) if (elements.has(id)) exercised.add(id);
    for (const id of r.elementsMissing || []) if (elements.has(id)) missing.add(id);
    for (const i of r.issues || []) {
      const key = issueKey(i);
      if (seen.has(key)) continue;
      seen.add(key);
      issues.push(i);
    }
  }

  // Flows a batch never reported on (crashed, out of budget) are "not run".
  const reported = new Set(flows.map((f) => f.id));
  for (const f of map.flows) if (!reported.has(f.id)) flows.push({ ...f, status: 'not run' });

  const total = elements.size;
  const untested = [...elements.keys()].filter((id) => !exercised.has(id) && !missing.has(id));
  return {
    flows,
    issues,
    coverage: {
      elements: total,
      exercised: exercised.size,
      missingOnPage: [...missing],
      untested,
      percent: total ? Math.round((exercised.size / total) * 100) : 0,
    },
  };
}
