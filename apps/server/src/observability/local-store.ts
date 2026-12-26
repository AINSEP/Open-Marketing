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

/** What the local store needs from its caller. Labels are put in a form it keeps. Errors must already be
 * masked, and the run's keys are not passed on: the store would then blank every later AI row of that
 * trace, because the AI records are written by a second store that never learns those keys. */
export function forLocalStore({ port }: { port: ObservabilityPort }): ObservabilityPort {
    return { ...port,
        trackOperation: input => port.trackOperation(input.attributes
            ? { ...input, attributes: savedAttributes({ attributes: input.attributes }) } : input),
        reportError: ({ error, context }) => port.reportError({ error, context: { ...context, exactSecrets: [] } }),
    };
}
