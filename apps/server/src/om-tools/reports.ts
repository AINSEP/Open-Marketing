import { pageQuerySchema } from '@open-marketing/contracts';
import { localFailure } from '../composition/local-auth.js';
import { refreshableReportKeys, savedReportSchemas, type SavedReports } from '../composition/saved-reports.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { serviceDefinition, workspaceItemReview } from './service-definition.js';

const { saveInput, getInput, reportKey } = savedReportSchemas;
export const savedReportReadToolNames = ['om_reports_list', 'om_reports_get', 'om_reports_export_csv'] as const;

/** Saved reports: pin a chat chart, list, reopen (optionally refreshed from saved ad results), export CSV, delete. */
export function savedReportDefinitions(required: { savedReports?: SavedReports }): OmToolDefinition[] {
    const reports = required.savedReports;
    if (!reports) return [];
    return [
        { ...serviceDefinition({ name: 'om_reports_save', policy: 'write', schema: saveInput,
            capability: 'Save a chart from chat to your Reports page. Pass the same spec you drew in chat (kind, data, categoryKey, series). '
                + 'To keep it refreshing from ad data, add source { kind: "campaign_results", pluginId, connectionId, accountId, lastDays } with categoryKey "campaign" and series from '
                + refreshableReportKeys.join(', ') + '. Pass edit with reportId and revision to rename or replace a saved report',
            invoke: ({ context, value, operationId }) => reports.save({ context, value, operationId }) }),
            search: { keywords: ['keep report', 'pin graph', 'save chart'],
                queries: ['Keep this report so I can open it later.', 'Can you pin this chart to Reports?'] } },
        { ...serviceDefinition({ name: 'om_reports_list', policy: 'read', schema: pageQuerySchema.partial(),
            capability: 'List the saved reports on the Reports page with their chart specs',
            invoke: ({ context, value }) => reports.list({ context, ...value }) }),
            search: { keywords: ['saved report list', 'where reports', 'charts'],
                queries: ['Where are the reports I saved?', 'Show me my saved charts.'] } },
        { ...serviceDefinition({ name: 'om_reports_get', policy: 'read', schema: getInput,
            capability: 'Open one saved report. Pass refresh true to reload its rows from saved campaign results; reports saved without a source keep their saved numbers',
            invoke: ({ context, value, signal }) => reports.get({ context, value }, { signal }) }),
            search: { keywords: ['reopen report', 'refresh saved chart', 'load report'],
                queries: ['Can you open my sales report?', 'Refresh the numbers in my saved report.'] } },
        { ...serviceDefinition({ name: 'om_reports_export_csv', policy: 'read', schema: getInput,
            capability: 'Export one saved report as CSV text. The category column comes first, followed by each series. Cells that could run as formulas are neutralized',
            invoke: ({ context, value, signal }) => reports.exportCsv({ context, value }, { signal }) }),
            search: { keywords: ['export a report as CSV download comma-separated data', 'spreadsheet copy'],
                queries: ['Can I download this report as a spreadsheet?', 'Give me a comma separated copy of these results.'] } },
        { ...serviceDefinition({ name: 'om_reports_delete', policy: 'destructive', schema: reportKey,
            capability: 'Delete one saved report from the Reports page. The owner approves each deletion',
            async prepareReview({ context, value }) {
                const found = await reports.get({ context, value: { reportId: value.reportId } });
                return found.ok ? workspaceItemReview({ title: 'Delete this saved report?', name: found.value.name, kind: 'Saved report' })
                    : localFailure({ code: 'unavailable', message: 'No saved report with that ID in this workspace.' });
            },
            invoke: ({ context, value }) => reports.remove({ context, value }) }),
            search: { keywords: ['throw away report', 'delete chart', 'remove report'],
                queries: ['Throw away the saved November report.', 'Can you remove this chart from Reports?'] } },
    ];
}
