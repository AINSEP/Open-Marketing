import type { Readable } from 'node:stream';
import { z } from 'zod';
import { assistantFailureDetailMaxChars, idSchema } from '@open-marketing/contracts';
import { redactFailureText } from '../failure-detail.js';

const frame = z.object({
    service: z.literal('om-agent'), operation: z.literal('agent.cli.progress'), runId: idSchema,
    outcome: z.enum(['bridge_ready', 'bridge_failed', 'bridge_closed', 'tool_started', 'tool_completed',
        'login_environment_failed', 'child_spawned', 'child_error', 'child_exited', 'lifecycle_terminal', 'lifecycle_interrupted', 'cancel_failed', 'finish_failed', 'native_error']),
    vendorMessage: z.string().max(assistantFailureDetailMaxChars).optional().catch(undefined),
});
export type CliDiagnostic = Pick<z.infer<typeof frame>, 'runId' | 'outcome' | 'vendorMessage'>
    | { runId?: undefined; outcome: 'stderr'; vendorMessage: string };
const maxLine = 2048;

function readFrame({ line, receive, exactSecrets }: { line: string; receive(value: CliDiagnostic): void; exactSecrets?: readonly string[] }): void {
    if (!line.trim()) return;
    let data: unknown;
    try { data = JSON.parse(line); }
    catch { /* Plain stderr is classified below without retaining its text. */ data = undefined; }
    try {
        const parsed = frame.safeParse(data);
        if (!parsed.success) {
            const name = /^(TypeError|RangeError|Error|SyntaxError|ReferenceError|AbortError):/.exec(line)?.[1];
            return receive({ outcome: 'stderr', vendorMessage: name ?? 'Unrecognized agent diagnostic' });
        }
        const { runId, outcome, vendorMessage } = parsed.data;
        const detail = vendorMessage && redactFailureText({ text: vendorMessage, exactSecrets });
        receive({ runId, outcome, ...(detail ? { vendorMessage: detail } : {}) });
    } catch { /* Never retain unrecognized diagnostic bytes. */ }
}

/** Drain the owned agent pipe. Only fixed facts, a run lookup key and a redacted native error cross this boundary.
 * @complexity O(chunk length) with at most 2,048 characters retained, even for a missing newline.
 */
export function readCliDiagnostics({ stream, receive, exactSecrets }: { stream?: Readable | null; receive?(value: CliDiagnostic): void; exactSecrets?: readonly string[] }): void {
    if (!receive) { stream?.resume(); return; }
    let line: string | null = '';
    stream?.setEncoding('utf8').on('data', (chunk: string) => {
        const parts = chunk.split('\n');
        const tail = parts.pop() ?? '';
        for (const part of parts) {
            const joined = appendLine({ line, part });
            if (joined !== null) readFrame({ line: joined, receive, exactSecrets });
            line = '';
        }
        line = appendLine({ line, part: tail });
    }).once('end', () => { if (line) readFrame({ line, receive, exactSecrets }); });
}

function appendLine({ line, part }: { line: string | null; part: string }): string | null {
    return line === null || line.length + part.length > maxLine ? null : line + part;
}
