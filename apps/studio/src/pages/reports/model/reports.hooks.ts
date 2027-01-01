import { readToolPage, type ToolPage } from '../../../shared/api/tool-pages.js';
/** Saved reports: charts pinned from chat. The server owns storage, refresh and CSV; this model
 * only reads, triggers and downloads. Deletion runs through the shared operation runner so the
 * shell shows the owner's approval card. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import { chartSpecSchema, createChartProviderRegistry, withSeriesLabels } from '@jini-ai/ui/charts';
import type { ChartSpec } from '@jini-ai/core/contracts/charts';
import { idSchema } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { useAddonOperation } from '../../../shared/api/addon-operation.hooks.js';
import type { StudioChartHost } from '../../../features/chart-providers/index.js';

export type ReportsProps = { api: StudioApiPort; runtime: StudioRuntime; charts?: { host: StudioChartHost; revision: number }; siteProvider?: string };
export const savedReportSchema = z.object({ reportId: idSchema, revision: z.number().int().positive(), name: z.string().min(1).max(120),
  spec: z.record(z.string(), z.unknown()), source: z.object({ kind: z.literal('campaign_results') }).loose().optional(),
  refreshedAt: z.number().int().nonnegative().optional(), updatedAt: z.number().int().nonnegative() });
export type SavedReport = z.infer<typeof savedReportSchema>;
const listSchema = z.object({ items: z.array(savedReportSchema).max(100), cursor: idSchema.nullable() });
const csvSchema = z.object({ reportId: idSchema, filename: z.string().min(1).max(100), csv: z.string().max(70_000), rows: z.number().int().nonnegative() });
const deletedSchema = z.object({ reportId: idSchema, deleted: z.literal(true) });
const failed = 'Could not finish that report action.';
const unlisted = 'Reports unavailable.';

type ToolInput = Parameters<NonNullable<StudioApiPort['tool']>>[0]['call']['input'];
type ReportToolName = 'om_reports_list' | 'om_reports_refresh' | 'om_reports_get' | 'om_reports_export_csv';
async function call<T>(required: ReportsProps & { name: ReportToolName; input: ToolInput; schema: z.ZodType<T>; signal: AbortSignal }): Promise<T | null> {
  const result = await required.api.tool?.({ call: { name: required.name, operationId: required.runtime.ids.next({}), input: required.input }, signal: required.signal }).catch(() => { /* The report view gets the same unavailable result for a rejected read. */ return null; });
  if (!result?.ok || result.value.status !== 'completed') return null;
  const parsed = required.schema.safeParse(result.value.output);
  return parsed.success ? parsed.data : null;
}

/** Save the server's CSV through a data URL; no object URL to revoke and no server round trip. */
export function downloadCsv(required: { filename: string; csv: string; doc?: Document }): void {
  const doc = required.doc ?? document;
  const link = doc.createElement('a');
  link.href = 'data:text/csv;charset=utf-8,' + encodeURIComponent(required.csv);
  link.download = required.filename;
  link.rel = 'noopener';
  doc.body.append(link);
  link.click();
  link.remove();
}

/** Without a chart host Jini draws its table fallback from an empty provider registry. */
export function useEmptyChartRegistry() {
  const [empty] = useState(() => createChartProviderRegistry({ providers: [] }));
  return empty;
}

/** Admit the stored spec with Jini's chart schema; an unreadable spec shows an error, not a chart. */
function chartSpec({ report }: { report: SavedReport }): ChartSpec | null {
  const parsed = chartSpecSchema.safeParse(report.spec);
  return parsed.success ? withSeriesLabels({ spec: parsed.data }) : null;
}

/** List once per mount; each action owns the single in-flight slot.
 * @example const reports = useReports({ api, runtime }) */
export function useReports(required: ReportsProps) {
  const { api, runtime } = required;
  const [items, setItems] = useState<SavedReport[]>([]);
  const [pageState, setPageState] = useState<ToolPage<SavedReport>>();
  const source = useMemo(() => ({ api, runtime }), [api, runtime]);
  const [loaded, setLoaded] = useState<ReportsProps>();
  const [pending, setBusy] = useState(false);
  const busy = pending || loaded !== source;
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  const operation = useAddonOperation({ api, runtime });
  const load = useCallback((input: { signal: AbortSignal; previous?: ToolPage<SavedReport> }) => {
    return readToolPage({ count: 50, signal: input.signal, read: cursor =>
      call({ ...source, name: 'om_reports_list', input: { limit: 50, ...cursor }, schema: listSchema, signal: input.signal }) }, input.previous).then(page => {
      if (input.signal.aborted) return;
      setBusy(false);
      setLoaded(source);
      if (page) { setItems(page.items); setPageState(page); setError(''); } else setError(unlisted);
    });
  }, [source]);
  useEffect(() => {
    const controller = runtime.abort();
    active.current = controller;
    void load({ signal: controller.signal });
    return () => { controller.abort(); active.current = null; };
  }, [load, runtime]);

  async function loadMore() {
    const controller = active.current;
    if (!controller || busy || operation.waiting || !pageState?.cursor) return;
    setBusy(true); setError('');
    await load({ signal: controller.signal, previous: { ...pageState, items } });
  }
  /** Only a failed list read can be retried as is; a failed action is pressed again on its own card. */
  async function retry() {
    const controller = active.current;
    if (pageState?.cursor) return loadMore();
    if (!controller || busy) return;
    setBusy(true);
    await load({ signal: controller.signal });
  }
  async function act<T>(input: { name: ReportToolName; arguments: ToolInput; schema: z.ZodType<T> }): Promise<T | null> {
    const controller = active.current;
    if (busy || !controller) return null;
    setBusy(true); setError('');
    const value = await call({ api, runtime, name: input.name, input: input.arguments, schema: input.schema, signal: controller.signal });
    if (controller.signal.aborted) return null;
    setBusy(false);
    if (!value) setError(failed);
    return value;
  }
  async function refresh({ report }: { report: SavedReport }) {
    const { reportId, revision } = report;
    const next = await act({ name: 'om_reports_refresh', arguments: { reportId, revision }, schema: savedReportSchema })
      ?? await act({ name: 'om_reports_get', arguments: { reportId }, schema: savedReportSchema });
    if (next && next.revision === revision) setError(failed);
    if (next) setItems(current => current.map(item => item.reportId === next.reportId ? next : item));
  }
  async function exportCsv({ report }: { report: SavedReport }) {
    const file = await act({ name: 'om_reports_export_csv', arguments: { reportId: report.reportId }, schema: csvSchema });
    if (file) downloadCsv(file);
  }
  async function remove({ report }: { report: SavedReport }) {
    const result = await operation.run({ name: 'om_reports_delete', input: { reportId: report.reportId, revision: report.revision }, schema: deletedSchema });
    if (!result.ok) { setError(failed); return; }
    setItems(current => current.filter(item => item.reportId !== report.reportId));
  }
  const cards = items.map(report => ({ report, spec: chartSpec({ report }), busy: busy || operation.waiting, onRefresh: () => void refresh({ report }),
    onExport: () => void exportCsv({ report }), onDelete: () => void remove({ report }) }));
  return { cards, hasMore: Boolean(pageState?.cursor), loadMore, busy: busy || operation.waiting, error, retry: error === unlisted ? retry : undefined };
}
