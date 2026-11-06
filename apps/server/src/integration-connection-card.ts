/** Human-only connection ingress; model input is public metadata, never credential values. */
import { z } from 'zod';
import { defineSecretCardTool } from '@jini-ai/ui/mcp-ui/secret-card';
import type { SecretCardField, SecretCardForm } from '@jini-ai/ui/mcp-ui/secret-card';
import { askThenReport } from '@jini-ai/daemon/surface-exchanges';
import type { SurfaceExchangeStore } from '@jini-ai/core';
import { idSchema, parseBoundary } from '@open-marketing/contracts';
import type { CallContext, CredentialCard, Outcome } from '@open-marketing/contracts';
import type { PluginService } from '@open-marketing/plugins';
import type { Integrations } from './integrations.js';
import type { CredentialCardManifest } from './integration-credential-cards.js';
import type { FrontendSessions } from './inbound/frontend.js';
import { toolInputSchema } from './om-tools.js';
import type { OmToolDefinition } from './om-tool-types.js';

const inputSchema = z.strictObject({ pluginId: idSchema, target: idSchema });
type Saved = { connectionId: string };
type Dependencies = { integrations: Pick<Integrations, 'connect' | 'setOAuthClient'>; addons: Pick<PluginService, 'setEnabled'>;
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
    return { title: card.title, description: card.intro, fields, submitLabel: 'Save and enable plugin',
        warning: 'Submitting saves these credentials sealed and turns this plugin on. Saved credentials are unverified until the assistant checks a read.' };
}

/** Validate direct answers as strictly as the declared form; browser validation is presentation only. */
function connectionValues(required: { card: CredentialCard; values: Readonly<Record<string, unknown>> }): Record<string, string | number | undefined> {
    const card = required.card;
    const fields = [...(card.fields ?? []), ...(card.secretFields ?? [])];
    const shape = Object.fromEntries(fields.map(field => {
        const scalar = card.saveKind === 'app-credentials' && 'type' in field && field.type === 'integer'
            ? z.number().int().safe() : z.string().min(1).max(8192);
        return [field.name, field.required ? scalar : scalar.optional()];
    }));
    const values = Object.fromEntries(Object.entries(required.values).filter(([, value]) => value !== undefined && value !== ''));
    return z.strictObject(shape).parse(values);
}

/** Existing sealed-store use cases own validation, audit and persistence; no provider call here. */
async function saveConnection(required: { dependencies: Dependencies; context: CallContext; card: CredentialCard; values: Readonly<Record<string, unknown>>; signal: AbortSignal }): Promise<Saved> {
    const { dependencies, context, card, signal } = required;
    const values = connectionValues({ card, values: required.values });
    if (signal.aborted) throw new Error('Connection cancelled');
    const connectionId = card.saveKind === 'oauth-client' ? 'oauth-client.' + card.pluginId : card.target;
    const result = card.saveKind === 'oauth-client'
        ? await dependencies.integrations.setOAuthClient({ context, request: { pluginId: card.pluginId, client: values } }, { signal })
        : await dependencies.integrations.connect({ context, request: { pluginId: card.pluginId, connectionId,
            plaintext: card.saveKind === 'api-key' ? z.string().min(1).max(32768).parse(values.token) : JSON.stringify(values) } }, { signal });
    if (!result.ok) throw new Error('Connection save refused');
    const enabled = await dependencies.addons.setEnabled({ context, request: { kind: 'agent-plugin', id: card.pluginId, enabled: true } }, { signal });
    if (!enabled.ok) throw new Error('Connection saved; plugin enable failed. Review Integrations.');
    return { connectionId };
}

/** Server-owned exact human card; dispatcher must detach this wait from the agent HTTP request. */
const cardKinds: readonly string[] = ['api-key', 'app-credentials', 'oauth-client'];
export function createIntegrationConnectionCard(required: Dependencies): OmToolDefinition {
    return { name: 'integrations_request_connection', revision: 'connection-card-v1', policy: 'write', effects: ['write'],
        capability: 'Human-only sealed connection', humanInteraction: true,
        description: 'Ask the owner for a connection using a secure card. Supply only pluginId and declared target; never ask for or pass secrets in chat. Submission enables the plugin. Saved is unverified: follow with a plugin read before claiming connected.',
        inputSchema: toolInputSchema({ schema: inputSchema }), parse: input => parseBoundary({ schema: inputSchema, input: input.input }),
        async invoke(input) {
            const parsed = inputSchema.safeParse(input.input);
            if (!parsed.success) return refusal({ message: 'Only pluginId and target are accepted' });
            const context: CallContext = { ...input.context, principal: { kind: 'owner', ownerId: input.context.scope.ownerId } };
            const manifest = await required.readCredentialCards({ context, pluginId: parsed.data.pluginId });
            if (!manifest.ok) return manifest;
            const card = manifest.value.credentialCards.find(card => card.target === parsed.data.target);
            if (!card || !cardKinds.includes(card.saveKind))
                return refusal({ message: unsupportedTarget({ requested: parsed.data.target, cards: manifest.value.credentialCards }) });
            const tool = defineSecretCardTool<CredentialCard, Saved, { status: string; connectionId?: string }>({
                toolId: 'integrations_request_connection', prepare: async () => card,
                form: ({ prep }) => connectionCardForm({ card: prep }),
                save: ({ values, signal }) => saveConnection({ dependencies: required, context, card, values, signal }),
                result: ({ run }) => run.status === 'saved' ? { status: 'saved, unverified', connectionId: run.saved.connectionId } : { status: run.status },
                outcome: ({ run }) => ({ title: card.title, state: run.status === 'saved' ? 'success' : 'failure',
                    message: run.status === 'saved' ? 'Saved, unverified. Plugin enabled. The assistant must check a read.' : 'Connection was not completed. Review Integrations or retry.' }),
            });
            try {
                const value = await tool.handler({ surfaceExchanges: required.surfaceExchanges, askThenReport })({
                    executionId: input.context.runId ?? 'connection', principal: { id: input.context.scope.ownerId },
                    run: { id: input.context.runId ?? 'connection' }, input: parsed.data, signal: input.signal!,
                }, { emitSurface: emission => required.frontend.surface({ context: input.context, emission }) });
                return { ok: true, value };
            } catch { return refusal({ message: 'Secure card unavailable; nothing was submitted' }); }
        },
    };
}
/** Names the cards that can open here, so the agent can correct itself instead of guessing. */
function unsupportedTarget(required: { requested: string; cards: readonly CredentialCard[] }): string {
    const token = required.cards.find(card => card.saveKind === 'api-key');
    if (token) return required.requested + ' needs browser sign-in, which is not set up. Call this tool again now with target ' + token.target + ': the owner pastes an access token into a secure card. Do not start browser sign-in.';
    const usable = required.cards.filter(card => cardKinds.includes(card.saveKind)).map(card => card.target);
    return required.requested + ' cannot open as a secure card. ' + (usable.length ? 'Call this tool again with target: ' + usable.join(', ') + '.' : 'Use Integrations.');
}
function refusal(required: { message: string }): Outcome<never> {
    return { ok: false, error: { code: 'unavailable', message: required.message, retryable: false } };
}
