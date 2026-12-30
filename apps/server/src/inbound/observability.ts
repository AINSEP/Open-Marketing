/** Owner-only timing reads, and the one endpoint the browser sends its own spans to. */
import {
    browserSpanBatchSchema, browserSpanReceiptSchema, epochSchema, observabilitySummarySchema, observabilitySummaryQuerySchema, parseBoundary,
    traceDetailSchema, traceIdSchema,
} from '@open-marketing/contracts';
import type { CallContext, Outcome } from '@open-marketing/contracts';
import { z } from 'zod';
import { localFailure } from '../composition/local-auth.js';
import type { ObservabilityService } from '../observability/service.js';
import type { HttpRequest, HttpResponse } from '../ports.js';
import { handleDiagnosticExport } from './diagnostic-export.js';
import { matchesRoute } from './route-match.js';

type Input = { request: HttpRequest; context?: CallContext; services: { observability?: ObservabilityService } };
const tracePath = /^\/api\/observability\/traces\/[^/]+$/;

/** Every failure here is a bad request; the reads themselves cannot report anything else. */
function respond<T>({ outcome, schema }: { outcome: Outcome<T>; schema: z.ZodType<T> }): HttpResponse {
    const result = outcome.ok ? parseBoundary({ schema, input: outcome.value }) : outcome;
    const headers = { 'cache-control': 'no-store' };
    if (result.ok) return { status: 200, body: result, headers };
    return { status: result.error.code === 'limit_exceeded' ? 413 : 400, body: result, headers };
}

const epochParameter = z.string().regex(/^\d+$/).transform(Number).pipe(epochSchema).optional();
const summarySearch = observabilitySummaryQuerySchema.extend({ since: epochParameter, until: epochParameter });

async function readSummary({ request, service }: { request: HttpRequest; service: ObservabilityService }): Promise<HttpResponse> {
    const query = parseBoundary({ schema: summarySearch,
        input: { window: request.query?.window ?? '24h', appVersion: request.query?.appVersion,
            since: request.query?.since, until: request.query?.until } });
    if (!query.ok) return respond({ outcome: query, schema: observabilitySummarySchema });
    return respond({ outcome: { ok: true, value: await service.summary(query.value) }, schema: observabilitySummarySchema });
}

function readTrace({ request, service }: { request: HttpRequest; service: ObservabilityService }): HttpResponse {
    const traceId = parseBoundary({ schema: traceIdSchema, input: request.path.slice(request.path.lastIndexOf('/') + 1) });
    if (!traceId.ok) return respond({ outcome: traceId, schema: traceDetailSchema });
    return respond({ outcome: { ok: true, value: service.trace({ traceId: traceId.value }) }, schema: traceDetailSchema });
}

async function recordSpans({ request, service }: { request: HttpRequest; service: ObservabilityService }): Promise<HttpResponse> {
    const body = request.readBody ? await request.readBody({}) : { ok: true as const, value: request.body };
    const batch = body.ok ? parseBoundary({ schema: browserSpanBatchSchema, input: body.value }) : body;
    if (!batch.ok) return respond({ outcome: batch, schema: browserSpanReceiptSchema });
    return respond({ outcome: { ok: true, value: service.record(batch.value) }, schema: browserSpanReceiptSchema });
}

function isOwner({ context }: { context?: CallContext }): boolean {
    return context?.principal.kind === 'owner' && context.principal.ownerId === context.scope.ownerId;
}

export async function handleObservabilityRequest(required: Input): Promise<HttpResponse> {
    const { request } = required;
    const service = required.services.observability;
    const exported = await handleDiagnosticExport({ request, context: required.context, settings: service?.exportSettings });
    if (exported) return exported;
    if (!service) return { status: 503, body: localFailure({ message: 'Timing records unavailable' }) };
    if (matchesRoute({ request, route: 'GET /api/observability/summary' })) return readSummary({ request, service });
    if (matchesRoute({ request, route: 'GET /api/observability/traces/:traceId' }, { path: tracePath })) return readTrace({ request, service });
    if (matchesRoute({ request, route: 'POST /api/observability/browser-spans' })) return recordSpans({ request, service });
    // Deleting recorded data is the owner's own write; the assistant asks through its tool and card.
    if (matchesRoute({ request, route: 'POST /api/observability/data/clear' }) && !isOwner({ context: required.context })) return { status: 403, body: localFailure({ code: 'forbidden', message: 'Owner access is required' }) };
    const diagnostic = await service.readDiagnostics?.({ request });
    if (diagnostic) return diagnostic;
    return { status: 404, body: localFailure({ code: 'invalid_input', message: 'Unknown observability route' }) };
}
