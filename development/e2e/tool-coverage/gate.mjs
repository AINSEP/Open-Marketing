import assert from 'node:assert/strict';

/** The newest attempt of each slice, so a slice that failed and then passed is read once.
 * @example newestAttempts({ names: ['e2e-web-2-attempt-1', 'e2e-web-2-attempt-2'] }) // ['e2e-web-2-attempt-2']
 */
export function newestAttempts({ names }) {
  /** @type {Map<string, { name: string, attempt: number }>} */
  const newest = new Map();
  for (const name of names) {
    const [, slice, number] = /^(.*)-attempt-(\d+)$/.exec(name) ?? [name, name, '0'];
    const attempt = Number(number);
    if (attempt >= (newest.get(slice)?.attempt ?? 0)) newest.set(slice, { name, attempt });
  }
  return [...newest.values()].map(({ name }) => name);
}

/** Rows come from the running app. Evidence comes only from assertions that passed in CI.
 * @param {{ catalog: Array<{ name: string, available: boolean }>, tested: Set<string>,
 * allowlist: Record<string, string>, base?: Record<string, string>,
 * capabilities: Array<{ surface: string, action: string, tools: string[] }> }} required */
export function toolCoverage({ catalog, tested, allowlist, base, capabilities }) {
  const names = new Set(catalog.map(({ name }) => name));
  const executable = new Set(catalog.filter(({ available }) => available).map(({ name }) => name));
  assert(catalog.length && names.size === catalog.length && executable.size, 'Empty or duplicate tool catalog');
  const covered = [...executable].filter(name => tested.has(name)).sort();
  const missing = [...executable].filter(name => !tested.has(name)).sort();
  const allowed = new Set(Object.keys(allowlist));
  const gaps = capabilities.filter(({ tools }) => !tools.some(name => executable.has(name)));
  return {
    covered, missing, gaps, unavailable: [...names].filter(name => !executable.has(name)).sort(),
    failures: [
      ...missing.filter(name => !allowed.has(name)).map(name => 'Uncovered tool: ' + name),
      ...[...allowed].flatMap(name => exceptionFailures({ name, allowlist, base, executable, tested })),
    ],
  };
}

function exceptionFailures({ name, allowlist, base, executable, tested }) {
  const failures = [];
  if (typeof allowlist[name] !== 'string' || !allowlist[name].trim()) failures.push('Exception needs a todo: ' + name);
  if (base && !Object.hasOwn(base, name)) failures.push('Allowlist grew: ' + name);
  if (tested.has(name) || !executable.has(name)) failures.push('Remove stale exception: ' + name);
  return failures;
}
