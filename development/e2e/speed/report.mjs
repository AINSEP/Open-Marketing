// Turns the raw samples into percentiles, a Markdown summary and the limit check. No browser, no files.
import { percentile } from '../../../apps/server/dist/observability/reader.js';

function stats({ values }) {
  const sorted = Array.from(values).filter(value => value !== null).sort((left, right) => left - right);
  if (!sorted.length) return { n: 0 };
  const at = ({ rank }) => Math.round(percentile({ sorted, rank }));
  return { n: sorted.length, p50: at({ rank: 50 }), p90: at({ rank: 90 }), p95: at({ rank: 95 }), p99: at({ rank: 99 }), max: Math.round(sorted.at(-1)) };
}

function byRequest({ samples }) {
  const groups = new Map();
  for (const { label, ms } of Array.from(samples).flatMap(({ requests }) => requests)) {
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(ms);
  }
  return [...groups].map(([label, values]) => ({ label, ...stats({ values }) }))
    .filter(({ n }) => n).sort(({ p95: left }, { p95: right }) => right - left);
}

/** What went wrong on one page open: the open itself, a lost request, each tool error. */
function sampleProblems({ outcome, requests }) {
  return [
    ...(outcome === 'ok' ? [] : [outcome]),
    ...(Array.from(requests).some(({ failed }) => failed) ? ['failed request'] : []),
    ...Array.from(requests).filter(({ error }) => error).map(({ label, error }) => label.split(' ').at(-1) + ' ' + error),
  ];
}

function screenResult({ screen, cold, warm }) {
  const all = [...(cold ? [cold] : []), ...warm];
  const problems = {};
  for (const problem of all.flatMap(sampleProblems)) problems[problem] = (problems[problem] ?? 0) + 1;
  return { screen, cold: cold && { usableMs: cold.usableMs, quietMs: cold.quietMs, outcome: cold.outcome, requests: cold.requests },
    warm: stats({ values: Array.from(warm, ({ usableMs }) => usableMs) }),
    quiet: stats({ values: Array.from(warm, ({ quietMs }) => quietMs) }),
    slowestRequests: byRequest({ samples: all }).slice(0, 3), problems };
}

/** Every restart begins with one, so there is a sample per page opened cold. */
function firstOpen({ samples }) {
  return { ...stats({ values: Array.from(samples, ({ usableMs }) => usableMs) }),
    quiet: stats({ values: Array.from(samples, ({ quietMs }) => quietMs) }),
    slowestRequests: byRequest({ samples }).slice(0, 3),
    neverUsable: Array.from(samples).filter(({ usableMs }) => usableMs === null).length };
}

function breaches({ result, limits }) {
  const limit = { coldMs: limits.coldMs, warmP90Ms: limits.warmP90Ms, ...limits.screens[result.screen] };
  const found = [];
  const cold = result.cold?.usableMs;
  if (cold === null || cold > limit.coldMs) found.push(result.screen + ' cold ' + (cold ?? 'never usable') + ' (limit ' + limit.coldMs + ')');
  if (!result.warm.n || result.warm.p90 > limit.warmP90Ms) found.push(result.screen + ' warm P90 ' + (result.warm.p90 ?? 'never usable') + ' (limit ' + limit.warmP90Ms + ')');
  return found;
}

export function report({ measured, limits, meta }) {
  const screens = Array.from(measured).map(screenResult);
  const firsts = Array.from(measured).flatMap(({ first }) => first ? [first] : []);
  const first = firstOpen({ samples: firsts });
  const requests = byRequest({ samples: [...firsts, ...Array.from(measured).flatMap(({ cold, warm }) => [...(cold ? [cold] : []), ...warm])] });
  const slowFirst = first.n && first.p90 > limits.coldMs ? ['first open after restart P90 ' + first.p90 + ' (limit ' + limits.coldMs + ')'] : [];
  return { ...meta, limitsMode: limits.mode, breaches: [...slowFirst, ...screens.flatMap(result => breaches({ result, limits }))],
    firstOpen: first, screens, requests };
}

const row = ({ cells }) => '| ' + Array.from(cells, value => value ?? '-').join(' | ') + ' |';
const table = ({ head, rows }) => [row({ cells: head }), row({ cells: Array.from(head, () => '---') }),
  ...Array.from(rows, cells => row({ cells }))].join('\n');
const slow = ({ list }) => Array.from(list, ({ label, p95 }) => '`' + label + '` ' + p95).join('<br>');
const problems = ({ found }) => Object.entries(found).map(([name, count]) => name + ' x' + count).join(', ');

export function markdown({ result }) {
  const first = result.firstOpen;
  return ['## Page speed', 'Commit ' + result.commit + '. Milliseconds until usable. ' + result.rounds
    + ' warm rounds; with about 20 samples P95 and P99 are close to the maximum, so read them with n.',
  '### First open after a restart (dashboard)',
  'Server just restarted and empty browser cache, through the sign-in link. The slowest thing a person meets.',
  table({ head: ['page', 'n', 'P50', 'P90', 'max', 'quiet P90', 'slowest requests (P95)', 'never usable'],
    rows: [['dashboard, first open', first.n, first.p50, first.p90, first.max, first.quiet.p90, slow({ list: first.slowestRequests }), first.neverUsable]] }),
  '### Pages',
  'Cold means: server restarted, dashboard opened once, then empty browser cache.',
  table({ head: ['page', 'cold', 'cold quiet', 'n', 'P50', 'P90', 'P95', 'P99', 'quiet P90', 'slowest requests (P95)', 'problems'],
    rows: Array.from(result.screens, s => [s.screen, s.cold?.usableMs, s.cold?.quietMs, s.warm.n, s.warm.p50, s.warm.p90,
      s.warm.p95, s.warm.p99, s.quiet.p90, slow({ list: s.slowestRequests }), problems({ found: s.problems })]) }),
  '### Requests',
  table({ head: ['request', 'n', 'P50', 'P90', 'P95', 'P99', 'max'],
    rows: Array.from(result.requests).slice(0, 40).map(r => ['`' + r.label + '`', r.n, r.p50, r.p90, r.p95, r.p99, r.max]) }),
  '### Over the limits (mode: ' + result.limitsMode + ')',
  result.breaches.length ? Array.from(result.breaches, line => '- ' + line).join('\n') : 'None.',
  '### Seed gaps', Array.from(result.seedGaps, line => '- ' + line).join('\n') || 'None.', ''].join('\n\n');
}
