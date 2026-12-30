import { diagnosticExportSettingsSchema, diagnosticExportViewSchema, parseBoundary } from '@open-marketing/contracts';
import { z } from 'zod';
import { localFailure } from '../composition/local-auth.js';
import type { DiagnosticExportPreferences } from '../observability/service.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { serviceDefinition } from './service-definition.js';

/** Read and update the same owner setting shown in Studio. Secrets remain in owner HTTP ingress. */
export function diagnosticExportDefinitions({ settings }: { settings?: DiagnosticExportPreferences }): OmToolDefinition[] {
    if (!settings) return [];
    return [
        { ...serviceDefinition({ name: 'om_diagnostic_export_get', policy: 'read', schema: z.strictObject({}), outputSchema: diagnosticExportViewSchema,
            capability: `Show where diagnostic records are exported and which fields are included.
Use when: The user asks where diagnostics go or what the export sends.
Don't use when: The user asks for a timing or error report.
Arguments: None.
Returns: Export settings and whether the launch environment supplies an export destination.
Side effects: None.
Fails when: These settings cannot be read in the active workspace (forbidden).`,
            invoke: async ({ context }) => settings.get({ context }) }),
            search: { keywords: ['diagnostic export', 'collector', 'OTLP', 'external telemetry'],
                queries: ['Where are my diagnostics being sent?', 'Is diagnostics export enabled?'] } },
        { ...serviceDefinition({ name: 'om_diagnostic_export_set', policy: 'write', sideEffects: 'external',
            schema: diagnosticExportSettingsSchema, outputSchema: diagnosticExportViewSchema,
            capability: `Change which diagnostic records the app sends to its configured service.
Use when: The user names a collector address or asks to change or stop diagnostic export.
Don't use when: The user wants to store a credential value. Direct them to Diagnostic export in Settings.
Arguments: Use enabled false to stop export. To enable, choose the address, record kinds, optional assistant fields, and references to credentials already stored for that address.
Returns: The saved setting. Credentials stay sealed.
Side effects: Changes future export. Turning export on requires approval. Local diagnostics continue to be recorded.
Fails when: The address or a stored credential reference cannot be used (invalid_input), or settings cannot be saved (unavailable).`,
            invoke: ({ context, value, reviewedArguments }) => settings.set({ context, settings: value,
                ...(!reviewedArguments && { requireAlreadyEnabled: true }) }) }),
            ownerAssistantWrite({ context, input }) {
                if (!diagnosticExportSettingsSchema.parse(input).enabled) return true;
                const current = settings.get({ context });
                return current.ok && current.value.settings.enabled;
            },
            exactApproval: true,
            review: 'Change diagnostic export for this workspace.',
            async preflight({ context, input }) {
                const parsed = parseBoundary({ schema: diagnosticExportSettingsSchema, input });
                return parsed.ok ? settings.validate({ context, settings: parsed.value })
                    : localFailure({ code: 'invalid_input', message: 'Use a collector address and stored credential references' });
            },
            search: { keywords: ['enable diagnostic export', 'stop telemetry export', 'configure OTLP'],
                queries: ['Send diagnostics to my collector.', 'Turn off export of diagnostic records.'] } },
    ];
}
