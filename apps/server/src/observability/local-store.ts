import type { ObservabilityPort, OperationTrackingInput } from '@jini-ai/core/contracts/observability';

/** The two attributes that say what a span timed, such as `GET /api/status` or `select campaigns`. */
const labelNames: readonly string[] = ['om.label', 'http.route'];
// The local store drops a text attribute that holds a space, so a label is saved with this in its place.
const savedSpace = '\u00b7';

export function isLabelName({ name }: { name: string }): boolean {
    return labelNames.includes(name);
}

/** A saved label with its spaces back. */
export function shownLabel({ label }: { label: string }): string {
    return label.replaceAll(savedSpace, ' ');
}

function savedAttributes({ attributes }: { attributes: NonNullable<OperationTrackingInput['attributes']> }) {
    return Object.fromEntries(Object.entries(attributes).map(([name, value]) =>
        [name, isLabelName({ name }) ? String(value).replace(/\s/gu, savedSpace).slice(0, 128) : value]));
}

type Operation = OperationTrackingInput;
type Tracked = ReturnType<ObservabilityPort['trackOperation']>;

/** OM times a request and a query as operations, for every destination. The store's Server and Database
 * tabs read its own request and query kinds, so those two are saved through the matching calls. */
function requestRow({ port, input }: { port: ObservabilityPort; input: Operation }): Tracked | undefined {
    const method = input.attributes?.['http.method'];
    if (!input.name.startsWith('http ') || typeof method !== 'string') return undefined;
    // `http GET /api/status`; an unmatched request has no route.
    const target = input.name.split(' ')[2] ?? '';
    const route = target.startsWith('/') ? target : '';
    const tracked = port.trackRequest({ method, path: route }, input.traceparent ? { traceparent: input.traceparent } : {});
    return { run: work => tracked.run ? tracked.run(work) : work(), end({ outcome, failed, attributes = {} }) {
        const status = attributes['http.status_code'];
        // A store that reads only the status number ignores the verdict, and `http.outcome` keeps it beside the row.
        const verdict = { outcome, failed };
        tracked.end({ ...verdict, statusCode: typeof status === 'number' ? status : failed ? 500 : 200, routePattern: route,
            attributes: { 'db.query_count': Number(attributes['om.db.count'] ?? 0), 'db.query_time_ms': Number(attributes['om.db.ms'] ?? 0) } });
    } };
}

/** The query already ran, so it is saved with its own duration, under the request it ran in. */
function queryRow({ port, input }: { port: ObservabilityPort; input: Operation }): Tracked | undefined {
    const { 'db.operation': operation, 'db.table': table, 'om.duration_ms': durationMs } = input.attributes ?? {};
    const recordFinished = port.recordFinished?.bind(port);
    if (input.name !== 'db.query' || operation === undefined || typeof durationMs !== 'number' || !recordFinished) return undefined;
    const startedAt = Date.now() - durationMs;
    const traceparent = port.activeTraceparent?.();
    return { run: work => work(), end: ({ outcome, failed }) => recordFinished({ kind: 'db.query', name: 'db', startedAt, durationMs,
        outcome, failed, attributes: { 'db.system': 'sqlite', 'db.operation': operation, ...(table === undefined ? {} : { 'db.table': table }) },
        ...(traceparent ? { traceparent } : {}) }) };
}

/** What the local store needs from its caller. Labels are put in a form it keeps. Errors must already be
 * masked, and the run's keys are not passed on: the store would then blank every later AI row of that
 * trace, because the AI records are written by a second store that never learns those keys. */
export function forLocalStore({ port }: { port: ObservabilityPort }): ObservabilityPort {
    return { ...port,
        trackOperation: input => requestRow({ port, input }) ?? queryRow({ port, input })
            ?? port.trackOperation(input.attributes ? { ...input, attributes: savedAttributes({ attributes: input.attributes }) } : input),
        reportError: ({ error, context }) => port.reportError({ error, context: { ...context, exactSecrets: [] } }),
    };
}
