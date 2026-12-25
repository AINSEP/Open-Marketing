import type { AppError, CallContext, ClockPort } from '@open-marketing/contracts';
import { localFailure } from '../composition/local-auth.js';
import type { WorkTrace } from '../composition/work-trace.js';
import { maskErrorText } from '../observability/error-text.js';

export type UnknownToolRecord = (required: { context: CallContext; name: string }) => void;

const windowMs = 60_000;
const namesPerWindow = 20;
const nameLength = 96;

/** A model's request for a known tool that was refused before the tool ran. A tool that runs records itself. */
export type RefusedToolRecord = (required: { context: CallContext; name: string; code: AppError['code'] }) => void;

/** Tool names come from the caller, so they are masked and cut before they are kept. */
function keptName({ name }: { name: string }): string {
    return maskErrorText({ text: name.slice(0, 1000) }).slice(0, nameLength);
}

function record({ context, label, code, trace }: { context: CallContext; label: string; code: AppError['code']; trace: WorkTrace }): void {
    const run = async () => localFailure({ code, message: 'Tool request refused' });
    // The caller already gets the refusal, even when the optional trace cannot be recorded.
    void trace({ context, name: 'server.tool.call', run }, { label }).catch(() => undefined);
}

export function createRefusedToolRecord({ trace }: { trace?: WorkTrace }): RefusedToolRecord {
    return ({ context, name, code }) => {
        if (trace) record({ context, label: keptName({ name }), code, trace });
    };
}

/** Records a call to a tool name that does not exist. The caller chose the name, so it is masked and cut.
 * A name is kept once a minute, and at most twenty names a minute, so a client that repeats itself or makes
 * names up cannot fill the store.
 */
export function createUnknownToolRecord({ clock, trace }: { clock: ClockPort; trace?: WorkTrace }): UnknownToolRecord {
    const kept = new Set<string>();
    let openedAt = 0;
    return ({ context, name }) => {
        if (!trace) return;
        const now = clock.now({});
        if (now - openedAt >= windowMs) { openedAt = now; kept.clear(); }
        const label = keptName({ name });
        if (kept.size >= namesPerWindow || kept.has(label)) return;
        kept.add(label);
        record({ context, label, code: 'not_implemented', trace });
    };
}
