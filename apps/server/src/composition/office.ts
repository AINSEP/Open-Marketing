import { AsyncLocalStorage } from 'node:async_hooks';
import type { ToolRegistration, ToolRegistry } from '@jini-ai/core';
import { deckUndo, type DeckStore } from '@jini-ai/office/slides';
import { ensureSchema, openSlideDecks, openSlideMarkups, type SlidesSqlitePort } from '@jini-ai/office/slides/sqlite';
import { registerSlidesTools } from '@jini-ai/office/slides/tools';
import { OfficeError } from '@jini-ai/office/storage';
import { toolDescriptorSchema, type AppError, type CallContext, type IdPort, type Outcome, type UnitOfWork } from '@open-marketing/contracts';
import { z } from 'zod';
import { serviceDefinition, workspaceItemReview } from '../om-tools/service-definition.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { scopeKey } from './calendar.js';
import { localFailure } from './local-auth.js';
import type { OfficeFiles } from './office-files.js';
import { compactToolPicture } from './tool-picture.js';

type Stores = { decks: DeckStore; markups: ReturnType<typeof openSlideMarkups> };
type Actor = 'user' | 'agent';
type OfficeCall = Stores & { context: CallContext; actor: Actor };
type RunInput = { id: string; actor: Actor; context: CallContext; value: unknown; signal?: AbortSignal };

/** Jini's slide tools the assistant gets, as om_deck_*. The others open, present or draw the page itself. */
const assistantTools = new Set(['list', 'get', 'create', 'add_slide', 'update_slide', 'duplicate_slide', 'move_slide', 'move_to',
    'remove_slide', 'rename', 'set_style', 'apply_theme', 'undo', 'capture', 'export', 'delete'].map(name => 'deck.' + name));
/** These read the Library through its own database calls, so they must not hold the connection lease. */
const libraryTools = new Set(['chart', 'image', 'preview', 'capture', 'export'].map(name => 'deck.' + name));
const storesMax = 64;
const failureCodes: Readonly<Record<string, AppError['code']>> = {
    'stale-revision': 'conflict', 'stale-delete-revision': 'conflict', 'already-exists': 'conflict', cancelled: 'cancelled',
    'missing-capability': 'unavailable', 'io-failed': 'unavailable', 'transaction-closed': 'unavailable', 'transaction-failed': 'unavailable',
};
const pictureOutput = z.object({ content: z.array(z.discriminatedUnion('type', [
    z.object({ type: z.literal('image'), mimeType: z.string(), data: z.string() }), z.object({ type: z.literal('text'), text: z.string() })])) });
export type Office = ReturnType<typeof bindOffice>;

const assistantToolName = ({ id }: { id: string }) => 'om_' + id.replace('.', '_');
/** Jini's text names its tools deck.*; the assistant knows them as om_deck_*. */
const assistantText = ({ text }: { text: string }) => text.replace(/\bdeck\.[a-z_]+/g, id => assistantTools.has(id) ? assistantToolName({ id }) : id);

/** Bind Jini's slide tools to Open Marketing's SQLite connection and Library, one deck store per workspace.
 * Jini registers its tools once. Each call then finds its own workspace, caller and stores through
 * AsyncLocalStorage, so Library reads and audit use the real caller.
 * Tools that only touch decks run wholly inside `unit.transaction`, which holds the connection's
 * exclusive lease. Library tools run outside it: their deck reads are single synchronous statements,
 * and Jini compares the revision again before it saves an export.
 * @example const office = bindOffice({ db: native, unit: database.unit, ids, files });
 * @complexity O(tools) construction, no I/O; the first call in a workspace creates Jini's slide tables if they are missing.
 */
export function bindOffice(required: { db: SlidesSqlitePort; unit: UnitOfWork; ids: IdPort; files: OfficeFiles }) {
    const calls = new AsyncLocalStorage<OfficeCall>();
    const tools = registerTools({ calls, files: required.files });
    const scopes = new Map<string, Stores>();
    async function storesFor({ context }: { context: CallContext }): Promise<Stores> {
        const workspaceId = scopeKey({ context });
        const stores = scopes.get(workspaceId) ?? await required.unit.transaction({ work: async () => {
            ensureSchema(required.db);
            return { decks: openSlideDecks({ port: required.db, workspaceId, changed() {} }), markups: openSlideMarkups({ port: required.db, workspaceId }) };
        } });
        scopes.delete(workspaceId);
        scopes.set(workspaceId, stores);
        const oldest = scopes.keys().next().value;
        if (scopes.size > storesMax && oldest !== undefined) scopes.delete(oldest);
        return stores;
    }
    async function run(input: RunInput): Promise<Outcome<unknown>> {
        const tool = tools.get(input.id);
        if (!tool) return localFailure({ code: 'invalid_input', message: 'There is no slide command named ' + input.id + '.' });
        const executionId = required.ids.next({});
        const context = { executionId, principal: { id: input.context.scope.ownerId }, run: { id: input.context.runId ?? executionId },
            input: input.value, signal: input.signal ?? new AbortController().signal };
        return settle({ work: async () => {
            const call = { ...await storesFor(input), context: input.context, actor: input.actor };
            const work = () => attempt({ work: () => calls.run(call, () => tool.handler(context)) });
            return libraryTools.has(input.id) ? work() : required.unit.transaction({ work });
        } });
    }
    const withDecks = <T>(input: { context: CallContext; work(decks: DeckStore): T }) => settle({ work: async () => {
        const { decks } = await storesFor(input);
        return required.unit.transaction({ work: () => attempt({ work: async () => input.work(decks) }) });
    } });
    const hosts: Readonly<Record<string, HostCard>> = { 'deck.delete': deleteCard({ withDecks }) };
    const definitions = [...tools.values()].filter(tool => assistantTools.has(tool.descriptor.id))
        .map(tool => toolDefinition({ tool, run }, hosts[tool.descriptor.id]));
    return { run, definitions };
}

function registerTools({ calls, files }: { calls: AsyncLocalStorage<OfficeCall>; files: OfficeFiles }): ReadonlyMap<string, ToolRegistration> {
    const tools = new Map<string, ToolRegistration>();
    const registry: ToolRegistry = {
        register: tool => { tools.set(tool.descriptor.id, tool); },
        has: ({ toolId }) => tools.has(toolId),
        list: () => [...tools.values()].map(tool => tool.descriptor),
    };
    const current = () => {
        const call = calls.getStore();
        if (!call) throw new OfficeError('transaction-closed', 'A slide command ran outside its request.');
        return call;
    };
    // Only deck.open and deck.present move an assistant to a page, and it has neither tool.
    const cannotNavigate = () => { throw new OfficeError('missing-capability', 'The assistant cannot open the Slides page. Give the user the deck link instead.'); };
    const slides = files.slides({ context: () => current().context });
    registerSlidesTools({ registry, policy: { authorize: () => 'allow' }, ...slides,
        // Studio draws structured decks in the editor. Assistant exports use the server's slide documents and capture.
        caller: ({ signal }) => ({ actor: current().actor, signal, chatScope: {
            renderDeck: ({ deck, format, slideId }, renderSignal) => {
                const index = slideId ? deck.slides.findIndex(slide => slide.id === slideId) : 0;
                return slides.renderer.render(deck, slides.documents, format, index, renderSignal);
            },
        } }),
        store: { get workspaceId() { return current().decks.workspaceId; }, list: () => current().decks.list(), get: input => current().decks.get(input), history: input => current().decks.history(input), create: (...input) => current().decks.create(...input),
            validateCreate: input => current().decks.validateCreate(input),
            edit: (...input) => current().decks.edit(...input), deleteDeck: input => current().decks.deleteDeck(input) },
        markups: { save: input => current().markups.save(input), get: input => current().markups.get(input) },
        navigate: cannotNavigate, setWorkspace: cannotNavigate });
    return tools;
}

function toolDefinition({ tool, run }: { tool: ToolRegistration; run(input: RunInput): Promise<Outcome<unknown>> }, host?: HostCard): OmToolDefinition {
    const { id, description, inputSchema, readOnly, requiresConfirmation } = tool.descriptor;
    const text = assistantText({ text: description ?? '' });
    const base = serviceDefinition<Record<string, unknown>>({ name: assistantToolName({ id }), capability: text.replace(/\.$/, ''),
        schema: host?.schema ?? z.record(z.string(), z.unknown()), prepareReview: host?.prepareReview,
        policy: requiresConfirmation ? 'destructive' : readOnly ? 'read' : 'write',
        invoke: async ({ context, value, signal }) => {
            const result = await run({ id, actor: 'agent', context, value, signal });
            if (!result.ok) return result;
            if (id === 'deck.capture') return settle({ work: () => compactToolPicture(pictureOutput.parse(result.value)) });
            return result;
        } });
    // Expose Jini's own input schema; Jini validates every field again when the tool runs.
    return { ...base, description: text, search: host?.search,
        inputSchema: toolDescriptorSchema.shape.inputSchema.parse(JSON.parse(assistantText({ text: JSON.stringify(inputSchema) }))) };
}

/** What Open Marketing adds to one of Jini's tools: the card the owner sees, and words to find it by. */
type HostCard = Pick<Parameters<typeof serviceDefinition<Record<string, unknown>>>[0], 'schema' | 'prepareReview'> & Pick<OmToolDefinition, 'search'>;

/** Jini's delete card shows the deck ID. The owner is shown the deck's title instead. */
function deleteCard({ withDecks }: { withDecks<T>(input: { context: CallContext; work(decks: DeckStore): T }): Promise<Outcome<T>> }): HostCard {
    return { schema: deckUndo, search: { keywords: ['delete presentation', 'remove slide deck'], queries: ['Delete the November report deck.'] },
        prepareReview: async ({ context, value }) => {
            const deck = await withDecks({ context, work: decks => decks.get({ id: String(value.id) }) });
            return deck.ok ? workspaceItemReview({ title: 'Delete this slide deck permanently?', name: deck.value.title, kind: 'Slide deck' }) : deck;
        } };
}

/** A transaction wraps whatever its body throws, which hides Jini's reason. So bodies return a failed Outcome,
 * which also rolls back, and only a failure around the body is caught here. */
async function settle<T>({ work }: { work(): Promise<Outcome<T>> }): Promise<Outcome<T>> {
    const result = await attempt({ work });
    return result.ok ? result.value : result;
}

/** Keep the real reason: Jini's messages are written for the caller, and a wrapped cause is added to them. */
async function attempt<T>({ work }: { work(): Promise<T> }): Promise<Outcome<T>> {
    try {
        return { ok: true, value: await work() };
    } catch (error) {
        const code = error instanceof OfficeError ? failureCodes[error.code] ?? 'invalid_input' : 'unavailable';
        return localFailure({ code, message: assistantText({ text: errorText({ error }) }).slice(0, 1024) });
    }
}

function errorText({ error }: { error: unknown }): string {
    if (!(error instanceof Error)) return String(error);
    return error.cause === undefined ? error.message : error.message + ' ' + errorText({ error: error.cause });
}
