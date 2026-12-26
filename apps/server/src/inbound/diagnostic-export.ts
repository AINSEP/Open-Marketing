import type { CallContext, Outcome } from '@open-marketing/contracts';
import { diagnosticExportCredentialPath, diagnosticExportCredentialSchema, diagnosticExportPath, diagnosticExportRoutes, diagnosticExportSettingsSchema } from '@open-marketing/contracts';
import { localFailure } from '../composition/local-auth.js';
import type { DiagnosticExportPreferences } from '../observability/service.js';
import type { HttpRequest, HttpResponse } from '../ports.js';

type Input = { request: HttpRequest; context?: CallContext; settings?: DiagnosticExportPreferences };

/** Owner HTTP ingress only. The credential value is write-only and bypasses tool arguments. */
export async function handleDiagnosticExport(required: Input): Promise<HttpResponse | undefined> {
    const { request, context, settings } = required;
    if (request.path !== diagnosticExportPath && request.path !== diagnosticExportCredentialPath) return;
    if (context?.principal.kind !== 'owner' || context.principal.ownerId !== context.scope.ownerId)
        return reply({ outcome: localFailure({ code: 'forbidden', message: 'Owner access is required' }) });
    if (!settings) return reply({ outcome: localFailure({ message: 'Export settings unavailable' }) });
    switch (required.request.method + ' ' + required.request.path) {
        case diagnosticExportRoutes.read: return reply({ outcome: settings.get({ context }) });
        case diagnosticExportRoutes.write:
        case diagnosticExportRoutes.credential: return write({ request, context, settings });
        default: return { status: 405, headers: { allow: request.path === diagnosticExportPath ? 'GET, POST' : 'POST' },
            body: localFailure({ code: 'invalid_input', message: 'Method is unavailable for this export route' }) };
    }
}

async function write({ request, context, settings }: { request: HttpRequest; context: CallContext; settings: DiagnosticExportPreferences }): Promise<HttpResponse> {
    const body = await request.readBody?.({}) ?? { ok: true as const, value: request.body };
    const invalid = () => reply({ outcome: localFailure({ code: 'invalid_input', message: 'Invalid diagnostic export request' }) });
    if (!body.ok) return invalid();
    if (request.path === diagnosticExportCredentialPath) {
        const parsed = diagnosticExportCredentialSchema.safeParse(body.value);
        return parsed.success ? reply({ outcome: await settings.storeCredential({ context, credential: parsed.data }) }) : invalid();
    }
    const parsed = diagnosticExportSettingsSchema.safeParse(body.value);
    return parsed.success ? reply({ outcome: await settings.set({ context, settings: parsed.data }) }) : invalid();
}

function reply({ outcome }: { outcome: Outcome<unknown> }): HttpResponse {
    const status = outcome.ok ? 200 : outcome.error.code === 'forbidden' ? 403 : outcome.error.code === 'invalid_input' ? 400 : 503;
    return { status, body: outcome, headers: { 'cache-control': 'no-store' } };
}
