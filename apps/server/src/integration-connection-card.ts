/** Secure connection card and shared sealed save. Model inputs contain public metadata only. */
import { z } from 'zod';
import { defineSecretCardTool } from '@jini-ai/ui/mcp-ui/secret-card';
import type { SecretCardField, SecretCardForm } from '@jini-ai/ui/mcp-ui/secret-card';
import { askThenReport } from '@jini-ai/daemon/surface-exchanges';
import type { SurfaceExchangeStore } from '@jini-ai/core';
import { idSchema, oneWordLineRuns, tokenPasteSchema, parseBoundary, wrappedWordRuns } from '@open-marketing/contracts';
import type { CallContext, CredentialCard, CredentialSaveKind, Outcome, TokenPasteResult, IdPort } from '@open-marketing/contracts';
import type { PluginService } from '@open-marketing/plugins';
import type { Integrations } from './integrations.js';
import { credentialConnectionValues, credentialTokenPattern } from './integration-credential-cards.js';
import type { CredentialCardManifest } from './integration-credential-cards.js';
import type { FrontendSessions } from './inbound/frontend.js';
import { localFailure } from './composition/local-auth.js';
import { cardRefusal } from './om-tools/unsent-refusal.js';
import { toolInputSchema } from './om-tool-schema.js';
import type { OmToolDefinition } from './om-tool-types.js';

const inputSchema = z.strictObject({ pluginId: idSchema.describe('Installed plugin that declares the credential form.'), target: idSchema.describe('Published form identifier. It must not be a secret.') });
type Saved = { connectionId?: string };
type Dependencies = { ids: IdPort; integrations: Pick<Integrations, 'connect' | 'setOAuthClient' | 'list' | 'setPluginSecret'>; addons: Pick<PluginService, 'setEnabled'>;
    readCredentialCards(required: { context: CallContext; pluginId: string }): Promise<Outcome<CredentialCardManifest>>;
    frontend: Pick<FrontendSessions, 'surface'>; surfaceExchanges: SurfaceExchangeStore };

/** Temporary declaration-to-SecretCardForm mapper. Replace when Jini ui/mcp-ui/credential-card ships.
 * No stored values are read; public integer fields retain native numeric types.
 */
export function connectionCardForm(required: { card: CredentialCard }): SecretCardForm {
    const card = required.card;
    const fields: SecretCardField[] = [
        ...(card.fields ?? []).map<SecretCardField>(field => card.saveKind === 'app-credentials' && field.type === 'integer'
            ? { kind: 'number', name: field.name, label: field.label, hint: field.hint, required: field.required, step: 1 }
            : { kind: 'string', name: field.name, label: field.label, hint: field.hint, required: field.required }),
        ...(card.secretFields ?? []).map(field => ({ kind: 'string' as const, secret: true as const,
            name: field.name, label: field.label, hint: field.hint, required: field.required, allowBlank: !field.required })),
    ];
    if (card.saveKind === 'plugin-secret') return { title: card.title, description: card.intro, fields, submitLabel: 'Save secret' };
    return { title: card.title, description: card.intro, fields, submitLabel: 'Save and enable plugin',
        warning: 'Submitting saves these credentials sealed and turns this plugin on. Saved credentials are unverified until the assistant checks a read.' };
}

/** Existing sealed-store use cases own validation, audit and persistence; no provider call here. */
export async function saveConnection(required: { dependencies: Pick<Dependencies, 'addons' | 'ids'> & { integrations: Omit<Dependencies['integrations'], 'setPluginSecret'> & Partial<Pick<Integrations, 'setPluginSecret'>> }; context: CallContext; card: CredentialCard; values: Readonly<Record<string, unknown>>; signal: AbortSignal }): Promise<Saved> {
    const { dependencies, context, card, signal } = required;
    const answered = Object.fromEntries(Object.entries(required.values).filter(([, value]) => value !== undefined && value !== ''));
    const values = credentialConnectionValues({ card, values: answered });
    if (!values) throw new ConnectionSaveError({ code: 'invalid_input' });
    if (signal.aborted) throw new ConnectionSaveError({ code: 'cancelled' });
    if (card.saveKind === 'plugin-secret') return savePluginSecret({ ...required, values });
    const connectionId = card.saveKind === 'oauth-client' ? 'oauth-client.' + card.pluginId : await connectionTarget(required);
    const result = card.saveKind === 'oauth-client'
        ? await dependencies.integrations.setOAuthClient({ context, request: { pluginId: card.pluginId, client: values } }, { signal })
        : await dependencies.integrations.connect({ context, request: { pluginId: card.pluginId, connectionId,
            plaintext: card.saveKind === 'api-key' ? z.string().min(1).max(32768).parse(values.token) : JSON.stringify(values), replace: true } }, { signal });
    if (!result.ok) throw new ConnectionSaveError({ code: result.error.code });
    const enabled = await dependencies.addons.setEnabled({ context, request: { kind: 'agent-plugin', id: card.pluginId, enabled: true } }, { signal });
    if (!enabled.ok) throw new ConnectionSaveError({ code: 'enable_failed' });
    return { connectionId };
}

async function savePluginSecret(required: Pick<Parameters<typeof saveConnection>[0], 'dependencies' | 'context' | 'card' | 'signal'> & { values: unknown }): Promise<Saved> {
    const { dependencies, context, card, values, signal } = required;
    const saved = await dependencies.integrations.setPluginSecret?.({ context, request: { pluginId: card.pluginId, values } }, { signal });
    if (!saved?.ok) throw new ConnectionSaveError({ code: saved?.error.code ?? 'unavailable' });
    return {};
}

/** Server-owned exact human card; dispatcher must detach this wait from the agent HTTP request.
 * cardKinds are the members it can save; oauth sign-in is a browser flow, not a sealed form.
 */
const cardKinds: readonly CredentialSaveKind[] = ['api-key', 'app-credentials', 'oauth-client', 'plugin-secret'];
export function createIntegrationConnectionCard(required: Dependencies): OmToolDefinition {
    return { name: 'integrations_request_connection', revision: 'connection-card-v2', policy: 'write', effects: ['write'],
        capability: 'Human-only sealed connection', humanInteraction: true,
        description: `Open a secure card so the owner can configure a plugin connection.
Use when: An installed plugin needs the owner to enter credentials or settings in a protected form.
Don't use when: The plugin already has a configured OAuth app and needs browser authorization — use integrations_oauth_start instead.
Arguments: Supply pluginId and a declared target only. An unavailable target can return valid alternatives. Never include secret values in chat or tool inputs.
Returns: A card outcome with status and optional connectionId. A saved connection is unverified until a scoped read confirms access.
Side effects: The owner can save credentials and enable the plugin from this card. A plugin-secret card only saves the declared secret fields.
Fails when: The target is not supported, the input has unexpected fields, or the secure card cannot be displayed (unavailable).`,
        inputSchema: toolInputSchema({ schema: inputSchema }), parse: input => parseBoundary({ schema: inputSchema, input: input.input }),
        async invoke(input) {
            const parsed = inputSchema.safeParse(input.input);
            if (!parsed.success) return cardRefusal({ message: 'Only pluginId and target are accepted' });
            const context: CallContext = { ...input.context, principal: { kind: 'owner', ownerId: input.context.scope.ownerId } };
            let manifest;
            try { manifest = await required.readCredentialCards({ context, pluginId: parsed.data.pluginId }); }
            catch { return cardRefusal({ message: 'Connection targets unavailable' }); }
            if (!manifest.ok) return cardRefusal({ code: manifest.error.code, message: 'Connection targets unavailable' });
            const card = manifest.value.credentialCards.find(card => card.target === parsed.data.target);
            // App setup only serves browser sign-in; a plugin with a token card connects through that instead.
            const tokenInstead = card?.saveKind === 'oauth-client' && manifest.value.credentialCards.some(other => other.saveKind === 'api-key');
            if (!card || !cardKinds.includes(card.saveKind) || tokenInstead)
                return cardRefusal({ message: unsupportedTarget({ cards: manifest.value.credentialCards }) });
            const tool = defineSecretCardTool<CredentialCard, Saved, { status: string; connectionId?: string }>({
                toolId: 'integrations_request_connection', prepare: async () => card,
                form: ({ prep }) => connectionCardForm({ card: prep }),
                save: ({ values, signal }) => saveConnection({ dependencies: required, context, card, values, signal }),
                result: ({ run }) => run.status === 'saved' ? run.saved.connectionId ? { status: 'saved, unverified', connectionId: run.saved.connectionId } : { status: 'saved' } : { status: run.status },
                outcome: ({ run }) => ({ title: card.title, state: run.status === 'saved' ? 'success' : 'failure',
                    message: run.status === 'saved' ? savedMessage({ card }) : run.status === 'failed' ? run.safeMessage : 'Connection was not completed. Review Integrations or retry.' }),
            }, { safeError: error => error instanceof ConnectionSaveError ? error.message : undefined });
            try {
                const value = await tool.handler({ surfaceExchanges: required.surfaceExchanges, askThenReport })({
                    executionId: input.context.runId ?? 'connection', principal: { id: input.context.scope.ownerId },
                    run: { id: input.context.runId ?? 'connection' }, input: parsed.data, signal: input.signal!,
                }, { emitSurface: emission => required.frontend.surface({ context: input.context, emission }) });
                return { ok: true, value };
            } catch { return localFailure<never>({ message: 'Could not verify the connection card outcome' }); }
        },
    };
}
function savedMessage(required: { card: CredentialCard }): string {
    return required.card.saveKind === 'plugin-secret' ? 'Secret saved.' : 'Saved, unverified. Plugin enabled. The assistant must check a read.';
}
/** Names the cards that can open here, so the agent can correct itself instead of guessing. */
function unsupportedTarget(required: { cards: readonly CredentialCard[] }): string {
    const token = required.cards.find(card => card.saveKind === 'api-key');
    if (token) return 'This target needs browser sign-in, which is not set up. Call this tool again now with target ' + token.target + ': the owner pastes an access token into a secure card. Do not start browser sign-in.';
    const usable = required.cards.filter(card => cardKinds.includes(card.saveKind)).map(card => card.target);
    return 'This target cannot open as a secure card. ' + (usable.length ? 'Call this tool again with target: ' + usable.join(', ') + '.' : 'Use Integrations.');
}

type TokenMatch = { card: CredentialCard; token: string; pieces?: readonly string[] };

/** Owner-only token ingress reuses the exact card save and enable path. No input is observed or echoed
 * on refusal. O(plugins * cards * words + runs); installed catalog capped at 1,000, cards at 32.
 */
export function createTokenPaste(required: Pick<Dependencies, 'readCredentialCards' | 'ids'> & {
    integrations: Omit<Dependencies['integrations'], 'setPluginSecret'>;
    addons: Pick<PluginService, 'list' | 'setEnabled'>;
}): (input: { context: CallContext; request: unknown; signal?: AbortSignal }) => Promise<Outcome<TokenPasteResult>> {
    return async input => {
        try {
            if (input.context.principal.kind !== 'owner' || input.context.principal.ownerId !== input.context.scope.ownerId)
                return tokenPasteFailure({ code: 'forbidden' });
            const parsed = tokenPasteSchema.request.safeParse(input.request);
            if (!parsed.success) return tokenPasteFailure({ code: 'invalid_input' });
            const cards = await installedTokenCards({ dependencies: required, context: input.context, signal: input.signal });
            const matches = tokenMatches({ cards, text: parsed.data.text });
            if (!matches.length) return { ok: true, value: { status: 'no-match' } };
            if (matches.length !== 1) return { ok: true, value: { status: 'ambiguous' } };
            const { card, token, pieces } = matches[0];
            await saveConnection({ dependencies: required, context: input.context, card, values: { token }, signal: input.signal ?? new AbortController().signal });
            return { ok: true, value: { status: 'saved', pluginId: card.pluginId, title: card.title, target: card.target,
                text: withoutToken({ text: parsed.data.text, token, pieces }) } };
        } catch { return tokenPasteFailure({ code: 'unavailable' }); }
    };
}

/** Enumerate disabled as well as enabled installed plugins; an incomplete plugin list fails closed. */
async function installedTokenCards(required: { dependencies: Parameters<typeof createTokenPaste>[0]; context: CallContext; signal?: AbortSignal }): Promise<CredentialCard[]> {
    const cards: CredentialCard[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
        const listed = await required.dependencies.addons.list({ context: required.context, query: { kind: 'agent-plugin', limit: 100, cursor } }, { signal: required.signal });
        if (!listed.ok) throw new Error('Catalog unavailable');
        for (const plugin of listed.value.items) {
            cards.push(...await readTokenCards({ ...required, pluginId: plugin.id }));
        }
        if (!listed.value.cursor) return cards;
        cursor = listed.value.cursor;
    }
    throw new Error('Catalog limit');
}

/** Full-word matching also guards against alternative regex branches bypassing manifest anchors. */
function tokenWords(required: { card: CredentialCard; words: string[] }): TokenMatch[] {
    const pattern = credentialTokenPattern({ pattern: required.card.tokenPattern! });
    return required.words.filter(word => pattern.test(word)).map(token => ({ card: required.card, token }));
}
/** Whole words first; whitespace-joined text only when no word matches, so a token beside prose stays a word.
 * Beside a whole word, every token wrapped over one-word lines also counts (a cut continuation or a second
 * token), so nothing is saved and no wrapped fragment is echoed.
 */
function tokenMatches(required: { cards: CredentialCard[]; text: string }): TokenMatch[] {
    const words = required.text.split(/[\s"'`,;:()<>[\]{}]+/).filter(Boolean);
    const direct = required.cards.flatMap(card => tokenWords({ card, words }));
    if (!direct.length) return joinedMatches({ cards: required.cards, runs: wrappedWordRuns({ text: required.text }) });
    return [...direct, ...joinedMatches({ cards: required.cards, runs: oneWordLineRuns({ text: required.text }) })];
}
function joinedMatches(required: { cards: CredentialCard[]; runs: readonly (readonly string[])[] }): TokenMatch[] {
    return required.runs.flatMap(pieces => required.cards.flatMap(card => tokenWords({ card, words: [pieces.join('')] }).map(match => ({ ...match, pieces }))));
}
function withoutToken(required: { text: string; token: string; pieces?: readonly string[] }): string {
    if (!required.pieces) return required.text.replaceAll(required.token, '').trim();
    const split = new RegExp(required.pieces.map(piece => piece.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')).join('\\s+'));
    return required.text.replace(split, '').trim();
}
function tokenPasteFailure(required: { code: 'forbidden' | 'invalid_input' | 'unavailable' }): Outcome<never> {
    return { ok: false, error: { code: required.code, message: 'Secure token save unavailable. Ask for the connection card.', retryable: false } };
}

/** A plugin whose cards cannot be read is skipped, so one bad manifest never blocks every long message.
 * A token meant for it ends as no-match, and the chat still refuses text that looks like a secret.
 */
async function readTokenCards(required: { dependencies: Parameters<typeof createTokenPaste>[0]; context: CallContext; pluginId: string }): Promise<CredentialCard[]> {
    const manifest = await required.dependencies.readCredentialCards({ context: required.context, pluginId: required.pluginId });
    if (!manifest.ok) return [];
    return manifest.value.credentialCards.filter(card => card.saveKind === 'api-key' && card.tokenPattern);
}

const saveReasons: Readonly<Record<string, string>> = {
    conflict: 'The connection changed. Refresh and try again.', forbidden: 'You do not have permission to save this connection.',
    invalid_input: 'A field is missing or invalid', unavailable: 'Credential storage is unavailable. Try again later.',
    cancelled: 'Connection cancelled.', enable_failed: 'Connection saved; plugin enable failed. Review Integrations.',
};
/** Only fixed, secret-free reasons are eligible for Jini's safeError projection. */
class ConnectionSaveError extends Error {
    constructor(required: { code: string }) { super(saveReasons[required.code] ?? 'Connection save failed. Try again later.'); }
}
/** Keep revoked IDs terminal. A reconnect gets new authority; later saves replace its saved row. */
async function connectionTarget(required: { dependencies: { ids: IdPort; integrations: Pick<Integrations, 'list'> }; context: CallContext; card: CredentialCard; signal: AbortSignal }): Promise<string> {
    const { card, dependencies, context, signal } = required;
    const listed = await dependencies.integrations.list({ context, query: { pluginId: card.pluginId, limit: 100 } }, { signal });
    if (!listed.ok) throw new ConnectionSaveError({ code: listed.error.code });
    if (listed.value.cursor) throw new ConnectionSaveError({ code: 'unavailable' });
    const saved = listed.value.items.find(row => row.pluginId === card.pluginId && row.status === 'saved' && (row.connectionId === card.target || row.connectionId.startsWith(card.target + '.')));
    if (saved) return saved.connectionId;
    return listed.value.items.some(row => row.connectionId === card.target) ? card.target + '.' + dependencies.ids.next({}) : card.target;
}
