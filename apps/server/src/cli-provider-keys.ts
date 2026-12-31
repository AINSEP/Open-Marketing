/** Provider API keys for chat CLIs. Jini owns the credential tool and its secure card; OM's sealed host-secret
 * store keeps the value, and only the assistant helper can read it back to hand it to the CLI it spawns.
 */
import { createCliProviderKeySaveAdapter, createCredentialSaveTools, type CliProviderKeyCli } from '@jini-ai/agent-plugins/connect';
import { ToolInputError, type ToolHandler } from '@jini-ai/core';
import { defineSecretCardTool } from '@jini-ai/ui/mcp-ui/secret-card';
import { askThenReport } from '@jini-ai/daemon/surface-exchanges';
import type { SurfaceExchangeStore } from '@jini-ai/core';
import { z } from 'zod';
import { cliProviderEnvValue, parseBoundary, savedCliKeysQuerySchema, savedCliKeysSchema } from '@open-marketing/contracts';
import type { CallContext, CliInventory, Outcome } from '@open-marketing/contracts';
import type { Integrations } from './integrations.js';
import type { FrontendSessions } from './inbound/frontend.js';
import type { HttpRequest, HttpResponse } from './ports.js';
import { toolInputSchema } from './om-tool-schema.js';
import type { OmToolDefinition } from './om-tool-types.js';

export const cliKeyToolName = 'credential_save';
const kind = 'cli-provider-key';
const inputSchema = z.strictObject({
    kind: z.literal(kind).describe('Always cli-provider-key.'),
    target: z.string().min(3).max(129).describe('"<cli id>/<provider id>". A wrong value is refused with the list of valid targets. Never a key.'),
});

/** One sealed row per CLI and variable name; saving again replaces it. */
function secretId({ agentId, envName }: { agentId: string; envName: string }): string {
    return ['cli-provider-key', agentId, envName].join('.');
}

type Dependencies = { integrations: Pick<Integrations, 'setHostSecret'>; frontend: Pick<FrontendSessions, 'surface'>;
    surfaceExchanges: SurfaceExchangeStore; runtimeIds(required: { context: CallContext }): Promise<string[]>;
    inventory(required: Record<string, never>): Promise<Outcome<CliInventory>> };

/** The CLIs the card can save for: offered by an enabled plugin, with a key table reported by the helper. */
async function savableClis(required: { dependencies: Dependencies; context: CallContext }): Promise<CliProviderKeyCli[]> {
    const { dependencies } = required;
    const [ids, inventory] = await Promise.all([dependencies.runtimeIds(required), dependencies.inventory({})]);
    if (!inventory.ok) return [];
    return inventory.value.runtimes.filter(runtime => ids.includes(runtime.runtimeId) && runtime.savableKeys?.length)
        .map(runtime => ({ id: runtime.runtimeId, name: runtime.name, providerKeys: runtime.savableKeys }));
}

async function saveKey(required: { dependencies: Dependencies; context: CallContext; agentId: string; envName: string; value: string }): Promise<void> {
    const { dependencies, context, agentId, envName, value } = required;
    const saved = await dependencies.integrations.setHostSecret({ context, id: secretId({ agentId, envName }), value });
    if (!saved.ok) throw new Error('Credential storage is unavailable');
}

const elsewhere: ToolHandler = async () => {
    throw new ToolInputError({ message: 'Only CLI provider keys are saved here. Use integrations_request_connection for plugin connections.' });
};

/** Jini's one credential tool, with the CLI-key adapter; OM's other credentials keep their own cards. */
function credentialSaveHandler(required: { dependencies: Dependencies; context: CallContext; clis: CliProviderKeyCli[] }): ToolHandler {
    const { dependencies, context, clis } = required;
    const cliProviderKey = createCliProviderKeySaveAdapter({
        toolId: cliKeyToolName, app: { appName: 'open-marketing', appVersion: '1' }, cards: { defineSecretCardTool },
        surfaceExchanges: dependencies.surfaceExchanges, askThenReport, clis: () => clis,
        authorize: async ({ ctx }) => {
            if (ctx.principal.id !== context.scope.ownerId) throw new ToolInputError({ message: 'Only the owner can save a key.' });
        },
        save: ({ agentId, envName, value }) => saveKey({ dependencies, context, agentId, envName, value }),
    });
    const { buildCredentialSaveRegistrations } = createCredentialSaveTools({ metadata: {}, toolId: cliKeyToolName,
        categories: ['AI models'], catalogModule: 'apps/server/src/cli-provider-keys.ts',
        messages: { description: 'Save a provider API key for a chat CLI in a secure form.', oauthRefusal: 'Browser sign-in is not handled here.' } });
    const [registration] = buildCredentialSaveRegistrations({ adapters: { cliProviderKey, apiCreate: elsewhere, apiRotate: elsewhere,
        mediaProvider: elsewhere, sourceControl: elsewhere, publishHost: elsewhere, agentPluginToken: elsewhere, pluginProvider: elsewhere } });
    return registration!.handler;
}

/** Server-owned human card: the model names a CLI and provider, the person types the key. */
export function createCliProviderKeyTool(dependencies: Dependencies): OmToolDefinition {
    return { name: cliKeyToolName, revision: 'cli-provider-key-v1', policy: 'write', effects: ['write'],
        capability: 'Human-only sealed CLI provider key', humanInteraction: true,
        description: `Open a secure card where the owner saves a model provider API key for a chat CLI.
Use when: The owner wants a chat CLI to use their own provider key, or to replace a saved one.
Don't use when: A plugin needs a connection or settings — use integrations_request_connection instead.
Arguments: kind "cli-provider-key" and target "<cli id>/<provider id>". Never include a key in chat or tool inputs.
Returns: An object with saved, and agentId and providerId when saved. The CLI uses the key from its next run.
Side effects: Stores the key sealed. The CLI, and the commands it runs, can read it.
Fails when: The target is unknown (the message lists valid ones) or the secure card cannot be displayed (unavailable).`,
        inputSchema: toolInputSchema({ schema: inputSchema }), parse: input => parseBoundary({ schema: inputSchema, input: input.input }),
        search: { keywords: ['provider api key', 'CLI key', 'save model key'], queries: ['Save my provider API key for the chat CLI.', 'Replace the key my CLI uses.'] },
        async invoke(input) {
            const parsed = inputSchema.safeParse(input.input);
            if (!parsed.success) return refusal({ message: 'Only kind and target are accepted' });
            const context: CallContext = { ...input.context, principal: { kind: 'owner', ownerId: input.context.scope.ownerId } };
            try {
                const handler = credentialSaveHandler({ dependencies, context, clis: await savableClis({ dependencies, context }) });
                const run = input.context.runId ?? 'cli-key';
                const value = await handler({ executionId: run, principal: { id: context.scope.ownerId }, run: { id: run }, input: parsed.data, signal: input.signal! },
                    { emitSurface: emission => dependencies.frontend.surface({ context: input.context, emission }) });
                return { ok: true, value: value as Record<string, unknown> };
            } catch (error) {
                return refusal({ message: error instanceof ToolInputError ? error.message : 'Secure card unavailable; nothing was submitted' });
            }
        },
    };
}

function refusal({ message }: { message: string }): Outcome<never> {
    return { ok: false, error: { code: 'unavailable', message, retryable: false } };
}

type ReadRequest = { request: HttpRequest; authorized(required: { authorization?: string }): boolean;
    integrations: Pick<Integrations, 'hostSecrets'>; context: CallContext };

/** The helper's read-back. It can only name rows this card writes. Failures carry no value or error text. */
export async function handleSavedCliKeys(required: ReadRequest): Promise<HttpResponse> {
    if (!required.authorized({ authorization: required.request.authorization }))
        return failed({ status: 401, code: 'unauthenticated' });
    const query = await savedKeysQuery(required.request);
    if (!query) return failed({ status: 400, code: 'invalid_input' });
    const { agentId, names } = query;
    const ids = new Map(names.map(envName => [envName, secretId({ agentId, envName })]));
    const read = await required.integrations.hostSecrets({ context: required.context, ids: [...ids.values()] });
    if (!read.ok) return failed({ status: 503, code: 'unavailable' });
    const values = Object.fromEntries([...ids].flatMap(([envName, id]) => {
        const value = cliProviderEnvValue({ value: read.value[id] });
        return value === undefined ? [] : [[envName, value]];
    }));
    return { status: 200, body: { ok: true, value: savedCliKeysSchema.parse({ values }) } };
}

async function savedKeysQuery(request: HttpRequest) {
    if (request.method !== 'POST') return undefined;
    const body = request.readBody ? await request.readBody({}) : { ok: true as const, value: request.body };
    return body.ok ? savedCliKeysQuerySchema.safeParse(body.value).data : undefined;
}

function failed({ status, code }: { status: number; code: 'unauthenticated' | 'invalid_input' | 'unavailable' }): HttpResponse {
    return { status, body: { ok: false, error: { code, message: 'Saved CLI key unavailable', retryable: code === 'unavailable' } } };
}
