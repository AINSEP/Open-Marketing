/** Per-runtime CLI discovery over Jini's bound `detectAgents`; no I/O of its own. */
import type { DetectedAgent } from '@jini-ai/agent-runtime';

type Detect = (required: { agentIds: readonly string[] }) => Promise<DetectedAgent[]>;
export interface CliDiscovery {
 /** Every probe settled: rows in registry order, one per id. Rejects when any probe rejects. */
 readonly all: Promise<DetectedAgent[]>;
 /** One runtime's own probe. It never waits for a slower CLI; an unknown id waits for `all`. */
 one(required: { runtimeId: string }): Promise<DetectedAgent[]>;
 /** Whether this runtime's own probe has finished. */
 settled(required: { runtimeId: string }): boolean;
 /** Rows from probes that have finished so far, in registry order. */
 rows(): DetectedAgent[];
 /** A runtime picked after the scan began. Jini probes one CLI process at a time, so ask for it next. */
 prefer(required: { runtimeId: string }): void;
}

function unique(required: { rows: readonly DetectedAgent[] }): DetectedAgent[] {
 const seen = new Set<string>();
 return required.rows.filter(row => !seen.has(row.id) && Boolean(seen.add(row.id)));
}

/** Probe each runtime on its own, so a fast CLI is ready without waiting for the slowest of ~30.
 * Jini's `detectAgents` resolves only when every selected probe settles; one call per id keeps its
 * bound state, cache and dispose tracking while freeing each runtime from the others' timeouts.
 * @example const discovery = startCliDiscovery({ agentIds: ['codex'], detect: query => native.detectAgents(query, { force }) });
 * @complexity One probe per id; O(ids) bookkeeping.
 */
export function startCliDiscovery(required: { agentIds: readonly string[]; preferredRuntimeId?: string; detect: Detect; boost: Detect }): CliDiscovery {
 const done = new Map<string, DetectedAgent[]>();
 // Each native call sees just one id. Prioritize dispatch here and keep both result views in registry order.
 const first = required.preferredRuntimeId;
 const order = first && required.agentIds.includes(first) ? [first, ...required.agentIds.filter(id => id !== first)] : required.agentIds;
 const jobs = new Map(order.map(runtimeId => [runtimeId, required.detect({ agentIds: [runtimeId] }).then(rows => {
  done.set(runtimeId, rows);
  return rows;
 })] as const));
 const all = Promise.all(required.agentIds.map(id => jobs.get(id)!)).then(lists => unique({ rows: lists.flat() }));
 const preferred = new Set(first ? [first] : []);
 return {
  all,
  one: ({ runtimeId }) => jobs.get(runtimeId) ?? all,
  settled: ({ runtimeId }) => done.has(runtimeId),
  rows: () => unique({ rows: required.agentIds.flatMap(runtimeId => done.get(runtimeId) ?? []) }),
  prefer({ runtimeId }) {
   if (!jobs.has(runtimeId) || done.has(runtimeId) || preferred.has(runtimeId)) return;
   preferred.add(runtimeId);
   // The scan's own job reports this probe's rows and errors; this call only moves it forward.
   required.boost({ agentIds: [runtimeId] }).catch(() => undefined);
  },
 };
}

/** Settled rows replace the earlier row for the same id; unsettled ids keep the earlier row. */
export function mergeDiscoveredRows(required: { base: readonly DetectedAgent[]; fresh: readonly DetectedAgent[] }): DetectedAgent[] {
 const fresh = new Map(required.fresh.map(row => [row.id, row]));
 const merged = required.base.map(row => fresh.get(row.id) ?? row);
 const known = new Set(merged.map(row => row.id));
 return [...merged, ...required.fresh.filter(row => !known.has(row.id))];
}
