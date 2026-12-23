import type { Readable } from 'node:stream';
import { z } from 'zod';
import { idSchema } from '@open-marketing/contracts';

const frame = z.object({
    service: z.literal('om-agent'), operation: z.literal('agent.cli.progress'), runId: idSchema,
    outcome: z.enum(['bridge_ready', 'bridge_failed', 'bridge_closed', 'tool_started', 'tool_completed',
        'child_spawned', 'child_error', 'child_exited', 'lifecycle_terminal', 'lifecycle_interrupted', 'cancel_failed', 'finish_failed']),
});
export type CliDiagnostic = Pick<z.infer<typeof frame>, 'runId' | 'outcome'>;
const maxLine = 2048;

function readFrame({ line, receive }: { line: string; receive(value: CliDiagnostic): void }): void {
    try {
        const parsed = frame.safeParse(JSON.parse(line) as unknown);
        if (parsed.success) receive({ runId: parsed.data.runId, outcome: parsed.data.outcome });
    } catch { /* Never retain unrecognized diagnostic bytes. */ }
}

/** Drain the owned agent pipe. Only fixed facts and a run lookup key cross this boundary.
 * @complexity O(chunk length) with at most 2,048 characters retained, even for a missing newline.
 */
export function readCliDiagnostics({ stream, receive }: { stream?: Readable | null; receive?(value: CliDiagnostic): void }): void {
    if (!receive) { stream?.resume(); return; }
    let line: string | null = '';
    stream?.setEncoding('utf8').on('data', (chunk: string) => {
        const parts = chunk.split('\n');
        const tail = parts.pop() ?? '';
        for (const part of parts) {
            const joined = appendLine({ line, part });
            if (joined !== null) readFrame({ line: joined, receive });
            line = '';
        }
        line = appendLine({ line, part: tail });
    });
}

function appendLine({ line, part }: { line: string | null; part: string }): string | null {
    return line === null || line.length + part.length > maxLine ? null : line + part;
}
