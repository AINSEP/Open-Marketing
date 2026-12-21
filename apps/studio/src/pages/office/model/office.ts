/** Pure Slides page rules: command bridging, the deck address in the URL and the live-refresh trigger. */
import { z } from 'zod';
import type { AppError, OfficeReply, Outcome } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';

/** Jini's page calls invoke(name, input) positionally. */
const pluginInvoke = z.function({ input: [z.string(), z.unknown()], output: z.unknown() });
/** Reads and exports leave a deck as it is; every other completed om_deck_* call changes one. */
export const deckWrites = /^(?:.*__)?om_deck_(?!(?:list|get|export)$)[a-z_]{1,40}$/;

export type OfficeView = { kind: 'loading' } | { kind: 'ready' } | { kind: 'failed'; error: AppError; off: boolean };
export interface OfficeRoute { readonly piece: 'slides'; readonly view: 'list' | 'editor' | 'presenter' | 'audience'; readonly params?: { readonly ref: string; readonly slideId?: string } }

/** Jini keeps the open deck in the URL as #/slides/<deck>[/present/<presenter|audience>/<slide>].
 * @example officeRoute({ hash: '#/slides/q3-report' }) // { piece: 'slides', view: 'editor', params: { ref: 'q3-report' } }
 */
export function officeRoute({ hash }: { hash: string }): OfficeRoute {
    const [ref, action, mode, slideId] = /^#\/slides\/([^?]*)/.exec(hash)?.[1]?.split('/') ?? [];
    if (!ref) return { piece: 'slides', view: 'list' };
    if (action === 'present' && slideId && (mode === 'presenter' || mode === 'audience')) return { piece: 'slides', view: mode, params: { ref, slideId } };
    return { piece: 'slides', view: 'editor', params: { ref } };
}

/** Run one page command as the signed-in user. Jini's page shows a thrown error's own message. */
export function officeInvoke(required: { officeCommand: NonNullable<StudioApiPort['officeCommand']>; signal: AbortSignal }) {
    return pluginInvoke.implementAsync(async (name, input) => {
        const reply = await required.officeCommand({ name, input: input ?? {}, signal: required.signal });
        if (!reply.ok) throw new Error(reply.error.message);
        return officeValue({ reply: reply.value });
    });
}

function officeValue({ reply }: { reply: OfficeReply }): unknown {
    if (reply.kind === 'value') return reply.value;
    const bytes = Uint8Array.from(atob(reply.base64), character => character.charCodeAt(0));
    return reply.name === undefined ? bytes : { name: reply.name, bytes };
}

/** Deleting a whole deck goes through OM's tool runner, so the owner sees the approval card. */
export function deckDeletion(required: { api: StudioApiPort; runtime: StudioRuntime; signal: AbortSignal }) {
    return async ({ deckId, expectedRevision }: { deckId: string; expectedRevision: number }): Promise<void> => {
        const operations = required.api.toolOperations;
        if (!operations) throw new Error('This Studio has no connection for deleting a slide deck');
        const result = await operations.run({ ...required, name: 'om_deck_delete', input: { id: deckId, revision: expectedRevision },
            schema: z.unknown(), target: required.runtime.ids.next({}) });
        if (!result.ok) throw new Error(result.error.message);
    };
}

/** Not installed (503) or not switched on (404) both send the owner to Agent Plugins. */
export function officeFailure({ error }: { error: AppError }): OfficeView {
    return { kind: 'failed', error, off: error.code === 'invalid_input' || error.code === 'unavailable' };
}

export function officeUnavailable({ message }: { message: string }): Outcome<never> {
    return { ok: false, error: { code: 'unavailable', message, retryable: false } };
}

/** The plugin is on but its page did not load, so the owner is not told to switch it on. */
export function officeBroken({ message }: { message: string }): Outcome<never> {
    return { ok: false, error: { code: 'protocol_mismatch', message, retryable: false } };
}
