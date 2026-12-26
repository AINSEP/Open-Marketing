import { z } from 'zod';
import type { ObservabilityExportSettings } from '@jini-ai/core/contracts/observability-module';

export const diagnosticExportPath = '/api/observability/export-settings';
export const diagnosticExportCredentialPath = '/api/observability/export-credential';

export const diagnosticExportRoutes = {
    read: 'GET ' + diagnosticExportPath,
    write: 'POST ' + diagnosticExportPath,
    credential: 'POST ' + diagnosticExportCredentialPath,
} as const;

const credentialRef = z.string().trim().min(1).max(64).regex(/^[a-zA-Z][a-zA-Z0-9._-]*$/)
    .describe('Name of a credential already stored for this service in Settings.');
const endpoint = z.url({ protocol: /^https?$/ }).max(1024)
    .describe('Base address of the OTLP HTTP receiver with no user info, query, or fragment.');
const headerCredential = z.strictObject({ credentialRef }).describe('Reference to a stored credential for the named header.');
const exportTarget = z.strictObject({
    endpoint,
    credentialRef: credentialRef.nullable().describe('Stored credential name for bearer authentication, or null.'),
    headers: z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9-]{0,63}$/), headerCredential)
        .refine(value => Object.keys(value).length <= 8).optional().describe('Named HTTP headers backed by stored credential references.'),
}).describe('Collector address and credential references.');

export const diagnosticExportSettingsSchema = z.discriminatedUnion('enabled', [
    z.strictObject({ enabled: z.literal(false).describe('Turn off outside export.') }),
    z.strictObject({
        enabled: z.literal(true).describe('Send selected diagnostics to the service.'),
        target: exportTarget,
        kinds: z.array(z.enum(['span', 'metric', 'error']).describe('One class of diagnostic records.')).min(1).max(3)
            .refine(values => new Set(values).size === values.length).describe('Distinct record kinds to send.'),
        aiFields: z.strictObject({
            model: z.boolean().describe('Include the provider and model names.'),
            toolNames: z.boolean().describe('Include tool names.'),
            tokens: z.boolean().describe('Include token counts.'),
        }).describe('Optional diagnostics about assistant activity.'),
    }),
]) satisfies z.ZodType<ObservabilityExportSettings>;

export const diagnosticExportViewSchema = z.strictObject({
    settings: diagnosticExportSettingsSchema,
    environmentConfigured: z.boolean(),
});
export const diagnosticExportCredentialSchema = z.strictObject({
    endpoint,
    ref: credentialRef,
    value: z.string().min(1).max(4096).regex(/^[!-~](?:[ -~]*[!-~])?$/),
});
export const diagnosticExportCredentialReceiptSchema = z.strictObject({ stored: z.boolean() });

export type DiagnosticExportSettings = z.infer<typeof diagnosticExportSettingsSchema>;
export type DiagnosticExportView = z.infer<typeof diagnosticExportViewSchema>;
export type DiagnosticExportCredential = z.infer<typeof diagnosticExportCredentialSchema>;
