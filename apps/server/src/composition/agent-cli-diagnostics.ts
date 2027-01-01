import type { Readable } from 'node:stream';
import { z } from 'zod';
import { reportFailure, type FailureReporter, appErrorSchema, cliExitSchema, assistantFailureDetailMaxChars, idSchema } from '@open-marketing/contracts';
import { redactFailureText } from '../failure-detail.js';

const serviceFrame = z.discriminatedUnion('operation', [
    z.object({ service: z.literal('om-agent'), operation: z.literal('agent.model'), runId: idSchema,
        outcome: z.literal('turn'), vendorMessage: appErrorSchema.shape.cause.unwrap() }),
    z.object({ service: z.literal('om-agent'), operation: z.literal('agent.http.request'), outcome: z.literal('unavailable'),
        vendorMessage: appErrorSchema.shape.cause.unwrap() }),
    z.object({ service: z.literal('om-agent'), operation: z.literal('agent.cli.inventory'), outcome: z.literal('fallback'),
        vendorMessage: z.enum(['discovery_pending', 'discovery_failed', 'catalog_unavailable']) }),
]);
type ServiceSink = (event: Omit<z.infer<typeof serviceFrame>, 'service'>) => void;

const frame = z.object({
    service: z.literal('om-agent'), operation: z.literal('agent.cli.progress'), runId: idSchema,
    outcome: z.enum(['bridge_ready', 'bridge_failed', 'bridge_closed', 'tool_started', 'tool_completed',
        'login_environment_failed', 'child_spawned', 'child_error', 'child_exited', 'lifecycle_terminal', 'lifecycle_interrupted', 'cancel_failed', 'finish_failed', 'native_error']),
    process: cliExitSchema.optional(),
    vendorMessage: z.string().max(assistantFailureDetailMaxChars).optional().catch(undefined),
});
export type CliDiagnostic = Pick<z.infer<typeof frame>, 'runId' | 'outcome' | 'vendorMessage' | 'process'>
    | { runId?: undefined; outcome: 'stderr'; vendorMessage: string; process?: undefined };
const maxLine = 2048;

function parsedLine({ line }: { line: string }): unknown {
    try { return JSON.parse(line); }
    catch { /* Plain stderr cannot be parsed, so it is classified below without its text. */ return undefined; }
}

/** Only the error class of an unframed line crosses this boundary, never its text. */
function plainStderr({ line }: { line: string }): CliDiagnostic {
    const name = /^(TypeError|RangeError|Error|SyntaxError|ReferenceError|AbortError):/.exec(line)?.[1];
    return { outcome: 'stderr', vendorMessage: name ?? 'Unrecognized agent diagnostic' };
}

function readFrame({ line, receive, exactSecrets, service, reporter }: { reporter?: FailureReporter; line: string; service?: ServiceSink; receive(value: CliDiagnostic): void; exactSecrets?: readonly string[] }): void {
    if (!line.trim()) return;
    try {
        const value = parsedLine({ line });
        const diagnostic = serviceFrame.safeParse(value);
        if (diagnostic.success) {
            const { service: _service, ...facts } = diagnostic.data;
            if (facts.operation === 'agent.model') reportFailure({ reporter, runId: facts.runId,
                operation: facts.operation, step: facts.outcome + ' ' + facts.vendorMessage, error: facts.vendorMessage });
            service?.(facts);
            return;
        }
        const parsed = frame.safeParse(value);
        if (!parsed.success) return receive(plainStderr({ line }));
        const { runId, outcome, vendorMessage, process } = parsed.data;
        const detail = vendorMessage && redactFailureText({ text: vendorMessage, exactSecrets });
        receive({ runId, outcome, ...(process ? { process } : {}), ...(detail ? { vendorMessage: detail } : {}) });
    } catch { /* Never retain unrecognized diagnostic bytes. */ }
}

/** Drain the owned agent pipe. Only fixed facts, a run lookup key and a redacted native error cross this boundary.
 * @complexity O(chunk length) with at most 2,048 characters retained, even for a missing newline.
 */
export function readCliDiagnostics({ stream, receive, exactSecrets, service, reporter }: { reporter?: FailureReporter; service?: ServiceSink; stream?: Readable | null; receive?(value: CliDiagnostic): void; exactSecrets?: readonly string[] }): void {
    if (!receive) { stream?.resume(); return; }
    let line: string | null = '';
    stream?.once('end', () => {
        if (line) readFrame({ line, receive, exactSecrets, service, reporter });
    });
    stream?.setEncoding('utf8').on('data', (chunk: string) => {
        const parts = chunk.split('\n');
        const tail = parts.pop() ?? '';
        for (const part of parts) {
            const joined = appendLine({ line, part });
            if (joined !== null) readFrame({ line: joined, receive, exactSecrets, service, reporter });
            line = '';
        }
        line = appendLine({ line, part: tail });
    });
}

function appendLine({ line, part }: { line: string | null; part: string }): string | null {
    return line === null || line.length + part.length > maxLine ? null : line + part;
}
