/** Pure Slides page rules: command bridging, the deck address in the URL and the live-refresh trigger. */
import { z } from 'zod';
import { boundedJsonSchema, officeCommandSchema } from '@open-marketing/contracts';
import type { AppError, OfficeReply, Outcome } from '@open-marketing/contracts';
import type { useT } from '@jini-ai/ui';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';

/** What Jini reports when the edits an owner left behind could not be saved. */
export interface OfficeSaveFailure { readonly code: string; readonly message: string; readonly title?: string }

/** The heading over a page that could not open. */
export function officeProblemTitle({ code, off, piece, t }: { code: AppError['code']; off: boolean; piece?: unknown; t: ReturnType<typeof useT> }): string {
    if (code === 'expired') return t('Office is taking longer than usual.');
    if (piece) return t('Office could not open.');
    return off ? t('Turn on the Office agent plugin to make slide decks here.') : t('Your slides could not open.');
}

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

/** Page edits run the assistant's own tools, so an edit is checked and recorded the same way whoever makes it. */
const deckEdits = {
    'deck.create': 'om_deck_create', 'deck.add_slide': 'om_deck_add_slide', 'deck.update_slide': 'om_deck_update_slide',
    'deck.duplicate_slide': 'om_deck_duplicate_slide', 'deck.move_slide': 'om_deck_move_slide', 'deck.move_to': 'om_deck_move_to',
    'deck.remove_slide': 'om_deck_remove_slide', 'deck.rename': 'om_deck_rename', 'deck.set_style': 'om_deck_set_style',
    'deck.apply_theme': 'om_deck_apply_theme', 'deck.undo': 'om_deck_undo',
} as const;
type DeckTool = typeof deckEdits[keyof typeof deckEdits] | 'om_deck_delete';
type DeckTools = { api: StudioApiPort; runtime: StudioRuntime; signal: AbortSignal };
const editedDeck = z.object({ id: z.string() });
const deckEdit = z.enum(Object.keys(deckEdits) as (keyof typeof deckEdits)[]);

/** Run one page command as the signed-in user. Jini's page shows a thrown error's own message.
 * An edit tool answers with an outline, so the page gets the whole deck from a second read. */
export function officeInvoke(required: DeckTools & { officeCommand: NonNullable<StudioApiPort['officeCommand']> }) {
    const read = async ({ name, input, signal }: { name: string; input: unknown; signal: AbortSignal }) => {
        if (!officeCommandSchema.shape.name.safeParse(name).success) throw new Error(notConnected({ name }));
        const reply = await required.officeCommand({ name, input: input ?? {}, signal });
        if (!reply.ok) throw new Error(reply.error.message);
        return officeValue({ reply: reply.value });
    };
    // Leaving the page must not cancel an edit that is still being saved.
    const saving = { ...required, signal: required.runtime.abort().signal };
    return pluginInvoke.implementAsync(async (name, input) => {
        const edit = deckEdit.safeParse(name);
        // Restoring a version saves the deck, so leaving the page must not cancel it either.
        if (!edit.success) return read({ name, input, signal: name === 'deck.restore' ? saving.signal : required.signal });
        const { id } = editedDeck.parse(await runDeckTool({ ...saving, name: deckEdits[edit.data], input }));
        return read({ name: 'deck.get', input: { id }, signal: saving.signal });
    });
}

function notConnected({ name }: { name: string }): string {
    return name === 'deck.save_markup' ? 'Open Marketing cannot send a marked-up slide to the assistant yet.' : 'Open Marketing has no slide command named ' + name + '.';
}

async function runDeckTool({ api, runtime, signal, name, input }: DeckTools & { name: DeckTool; input: unknown }): Promise<unknown> {
    const operations = api.toolOperations;
    if (!operations) throw new Error('This Studio has no connection for changing slide decks');
    // Jini's page leaves unset fields as undefined, which a tool call's JSON cannot carry.
    const json = boundedJsonSchema.safeParse(JSON.parse(JSON.stringify(input ?? {})));
    if (!json.success) throw new Error('This change cannot be saved: ' + json.error.issues[0]?.message);
    const result = await operations.run({ api, runtime, signal, name, input: json.data, schema: z.unknown(), target: runtime.ids.next({}) });
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
}

export function officeValue({ reply }: { reply: OfficeReply }): unknown {
    if (reply.kind === 'value') return reply.value;
    const bytes = Uint8Array.from(atob(reply.base64), character => character.charCodeAt(0));
    return reply.name === undefined ? bytes : { name: reply.name, bytes };
}

/** Deleting a whole deck goes through OM's tool runner, so the owner sees the approval card. */
export function deckDeletion(required: DeckTools) {
    return async ({ deckId, expectedRevision }: { deckId: string; expectedRevision: number }): Promise<void> => {
        await runDeckTool({ ...required, name: 'om_deck_delete', input: { id: deckId, revision: expectedRevision } });
    };
}

/** A save that ran out of time may still have worked, so only a real failure says "not saved".
 * @example saveFailureText({ failure: { code: 'conflict', message: 'This file changed.', title: 'Brief' }, t }) // Brief: Your last changes were not saved. This file changed.
 */
export function saveFailureText({ failure, t }: { failure: OfficeSaveFailure; t: ReturnType<typeof useT> }): string {
    // Only a conflict's message is written for people. Other failures carry technical text.
    const why = ['conflict', 'stale-revision', 'revision-conflict'].includes(failure.code) ? ' ' + failure.message : '';
    const reason = failure.code === 'OFFICE_SAVE_TIMEOUT'
        ? t('Saving took too long, so your last changes may be missing.')
        : (t('Your last changes were not saved.') + why).trim();
    return failure.title ? failure.title + ': ' + reason : reason;
}

/** Not installed (503) or not switched on (404) both send the owner to Agent Plugins. A server that never answered
 * arrives as `expired` and says nothing about the plugin. */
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
