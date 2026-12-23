import type { CallContext, ClockPort } from '@open-marketing/contracts';
import { localFailure } from '../composition/local-auth.js';
import type { WorkTrace } from '../composition/work-trace.js';
import { maskErrorText } from '../observability/error-text.js';

export type UnknownToolRecord = (required: { context: CallContext; name: string }) => void;

const windowMs = 60_000;
const namesPerWindow = 20;
const nameLength = 96;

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
        const label = maskErrorText({ text: name.slice(0, 1000) }).slice(0, nameLength);
        if (kept.size >= namesPerWindow || kept.has(label)) return;
        kept.add(label);
        const run = async () => localFailure({ code: 'not_implemented', message: 'Unknown tool name' });
        void trace({ context, name: 'server.tool.call', run }, { label }).catch(() => undefined);
    };
}
