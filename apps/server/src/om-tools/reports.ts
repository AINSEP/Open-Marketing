import { pageQuerySchema } from '@open-marketing/contracts';
import { refreshableReportKeys, savedReportSchemas, type SavedReports } from '../composition/saved-reports.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { serviceDefinition, workspaceItemReview } from './service-definition.js';

const { saveInput, getInput, reportKey } = savedReportSchemas;
export const savedReportReadToolNames = ['om_reports_list', 'om_reports_get'] as const;

/** Saved reports: pin a chat chart, list, reopen (optionally refreshed from saved ad results), export CSV, delete. */
export function savedReportDefinitions(required: { savedReports?: SavedReports }): OmToolDefinition[] {
    const reports = required.savedReports;
    if (!reports) return [];
    return [
        { ...serviceDefinition({ name: 'om_reports_save', policy: 'write', schema: saveInput,
            capability: `Save a chart from chat to the workspace Reports page.
Use when: You want to keep a chart or rename or replace a previously saved report.
Don't use when: You only want to open an existing chart — use om_reports_get instead.
Arguments: Pass the chart spec from chat. For a refreshable report use source kind campaign_results, categoryKey campaign and series from `
                + refreshableReportKeys.join(', ') + `. Set edit with reportId and revision to replace an existing report.
Returns: The saved report including reportId, revision, spec and optional source.
Side effects: Creates or replaces a local report. It does not change the original chat or ad metrics.
Fails when: The chart or source is invalid (invalid_input), the report is missing (unavailable), or its revision is stale (conflict)`,
            invoke: ({ context, value, operationId }) => reports.save({ context, value, operationId }) }),
            search: { keywords: ['keep report', 'pin graph', 'save chart'],
                queries: ['Keep this report so I can open it later.', 'Can you pin this chart to Reports?'] } },
        { ...serviceDefinition({ name: 'om_reports_list', policy: 'read', schema: pageQuerySchema.partial(),
            capability: `List charts saved to the Reports page.
Use when: You want to find a saved report or get its chart spec and current revision.
Don't use when: You already have a report ID and want one set of rows — use om_reports_get instead.
Arguments: The page defaults to 50 items. Use the returned cursor to continue.
Returns: An items list with reportId, name, revision and spec. Use reportId to open or export one.
Side effects: None; read-only.
Fails when: The report paging arguments are invalid (invalid_input)`,
            invoke: ({ context, value }) => reports.list({ context, ...value }) }),
            search: { keywords: ['saved report list', 'where reports', 'charts'],
                queries: ['Where are the reports I saved?', 'Show me my saved charts.'] } },
        { ...serviceDefinition({ name: 'om_reports_get', policy: 'read', schema: getInput,
            capability: `Open one saved report.
Use when: You want to revisit a saved chart.
Don't use when: You want updated rows. Use om_reports_refresh instead.
Arguments: Use reportId from om_reports_list.
Returns: A saved report with spec, rows and revision.
Side effects: None.
Fails when: The report is missing (unavailable)`,
            invoke: ({ context, value, signal }) => reports.get({ context, value }, { signal }) }),
            search: { keywords: ['reopen report', 'load report'],
                queries: ['Can you open my sales report?'] } },
        { ...serviceDefinition({ name: 'om_reports_refresh', policy: 'write', schema: reportKey,
            capability: `Refresh a saved chart from stored campaign results.
Use when: You need updated rows in a saved report.
Don't use when: You only want to read a report. Use om_reports_get.
Arguments: Use reportId and revision from om_reports_get or om_reports_list.
Returns: Updated report, rows and revision.
Side effects: Replaces the saved rows and advances the revision once.
Fails when: The source is missing (invalid_input) or the revision changed (conflict)`,
            invoke: ({ context, value, operationId, signal }) => reports.refresh({ context, value, operationId }, { signal }) }),
            search: { keywords: ['refresh saved chart', 'update report'],
                queries: ['Refresh the numbers in my saved report.'] } },
        { ...serviceDefinition({ name: 'om_reports_export_csv', policy: 'write', schema: getInput,
            capability: `Export one saved report as comma-separated text.
Use when: You want the chart rows in a spreadsheet-friendly format.
Don't use when: You want the report and its chart configuration — use om_reports_get instead.
Arguments: Use reportId from om_reports_list. Call om_reports_refresh first if updated rows are needed.
Returns: An object with filename, csv, row count (rows) and Library files. The category column comes first, then the chart series. Formula-like cells are neutralized.
Side effects: Saves a CSV in the workspace Library.
Fails when: The saved report is unavailable (unavailable)`,
            invoke: ({ context, value, signal }) => reports.exportCsv({ context, value }, { signal }) }),
            search: { keywords: ['export a report as CSV download comma-separated data', 'spreadsheet copy', 'table export'],
                queries: ['Can I download this report as a spreadsheet?', 'Give me a comma separated copy of these results.'] } },
        { ...serviceDefinition({ name: 'om_reports_delete', policy: 'destructive', schema: reportKey,
            capability: `Delete one saved chart from the Reports page.
Use when: You want to remove a specific saved report after reviewing its name.
Don't use when: You want to rename or replace the report — use om_reports_save instead.
Arguments: Use reportId and the latest revision from om_reports_list or om_reports_get. The owner reviews each removal.
Returns: A receipt with reportId and deleted set to true.
Side effects: Removes the saved report. It does not delete underlying campaign metrics or the original chat.
Fails when: The saved revision is stale (conflict) or the report cannot be found during review (unavailable)`,
            async prepareReview({ context, value }) {
                const found = await reports.get({ context, value: { reportId: value.reportId } });
                return found.ok ? workspaceItemReview({ title: 'Delete this saved report?', name: found.value.name, kind: 'Saved report' })
                    : found;
            },
            invoke: ({ context, value }) => reports.remove({ context, value }) }),
            search: { keywords: ['throw away report', 'delete chart', 'remove report'],
                queries: ['Throw away the saved November report.', 'Can you remove this chart from Reports?'] } },
    ];
}
