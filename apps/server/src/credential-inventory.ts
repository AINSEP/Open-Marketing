/** Credential metadata stays separate from explicit provider checks. Only the latter unseal a value. */
import { z } from 'zod';
import { isProviderKeySaved, providerKeyFields, type RuntimeProviderKey } from '@jini-ai/core/provider-keys';
import type { CredentialRepoPort } from '@open-marketing/credentials';
import { idSchema, integrationListSchema, modelProtocolSchema, type CallContext, type ModelProvider, type Outcome } from '@open-marketing/contracts';
import { cliSecretId, savableClis } from './cli-provider-keys.js';
import { localFailure } from './composition/local-auth.js';
import { modelBrokerServiceId, type Integrations } from './integrations.js';
import { serviceDefinition } from './om-tools/service-definition.js';
import type { OmToolDefinition } from './om-tool-types.js';

const keyTarget = z.string().min(3).max(129);
const page = z.strictObject({
    kind: z.enum(['connection', 'cli-provider-key']).describe('Which saved credentials to list.'),
    limit: z.int().min(1).max(50).optional().describe('Most items to return. Defaults to 25.'),
    cursor: idSchema.optional().describe('Cursor from the previous page. Omit for the first page.'),
    target: keyTarget.optional().describe('Only for cli-provider-key: "<cli id>/<provider id>" to show one pair.'),
});
const lookup = z.union([z.strictObject({ kind: z.literal('connection').describe('Check a saved connection.'),
    connectionId: idSchema.describe('Connection id from credential_list.') }),
    z.strictObject({ kind: z.literal('cli-provider-key').describe('Check a saved chat CLI key.'),
        target: keyTarget.describe('"<cli id>/<provider id>" from credential_list. Never a key.') })]);
const result = z.strictObject({ status: z.enum(['valid', 'invalid', 'missing', 'unavailable']) });
const cliPage = z.strictObject({ items: z.array(z.strictObject({ target: idSchema, status: z.enum(['saved', 'incomplete', 'missing']) })).max(50),
    cursor: idSchema.nullable() });

type Status = z.infer<typeof result>['status'];
type Target = { target: string; agentId: string; provider: RuntimeProviderKey };
type Dependencies = {
    keys: Parameters<typeof savableClis>[0]['dependencies'];
    repo: Pick<CredentialRepoPort, 'get' | 'saved'>;
    integrations: Pick<Integrations, 'list' | 'access'>;
    provider(input: { context: CallContext; pluginId: string }): Promise<ModelProvider | undefined>;
    probe(input: { protocol: Exclude<ModelProvider['protocol'], 'azure'>; apiKey: string; endpoint?: string }): Promise<unknown>;
};
type Input = { dependencies: Dependencies; context: CallContext; signal?: AbortSignal };

async function targets({ dependencies, context }: Input) {
    const clis = await savableClis({ dependencies: dependencies.keys, context });
    if (!clis.ok) throw new Error('CLI inventory unavailable');
    return clis.value.flatMap(cli => (cli.providerKeys ?? []).map(provider => ({
        target: cli.id + '/' + provider.providerId, agentId: cli.id, provider,
    })));
}

function fields({ agentId, provider }: Target) {
    return providerKeyFields({ provider }).map(({ envName }) => ({ envName, id: cliSecretId({ agentId, envName }) }));
}

async function list(input: Input & { value: z.infer<typeof page> }): Promise<Outcome<unknown>> {
    const { context, dependencies, signal, value: { kind, limit = 25, cursor, target } } = input;
    if (kind === 'connection') return dependencies.integrations.list({ context, query: { limit, cursor } }, { signal });
    const offset = z.string().regex(/^\d{1,6}$/).safeParse(cursor ?? '0');
    if (!offset.success) return localFailure({ code: 'invalid_input', message: 'Invalid credential cursor' });
    const start = Number(offset.data);
    const all = (await targets(input)).filter(entry => !target || entry.target === target);
    const visible = all.slice(start, start + limit);
    const connectionIds = visible.flatMap(entry => fields(entry).map(({ id }) => 'plugin-secret.' + id));
    const saved = await dependencies.repo.saved({ context, connectionIds }, { signal });
    if (!saved.ok) return localFailure({ message: 'Credential inventory unavailable' });
    const ids = new Set(saved.value);
    const items = visible.map(entry => {
        const savedNames = new Set(fields(entry).filter(({ id }) => ids.has('plugin-secret.' + id)).map(field => field.envName));
        const complete = isProviderKeySaved({ provider: entry.provider, savedNames });
        return { target: entry.target, status: complete ? 'saved' : savedNames.size ? 'incomplete' : 'missing' };
    });
    return { ok: true, value: { items, cursor: start + limit < all.length ? String(start + limit) : null } };
}

const response = z.object({ ok: z.boolean(), kind: z.string(), status: z.number().optional() });
async function check(input: Parameters<Dependencies['probe']>[0], { dependencies }: Input): Promise<Status> {
    const parsed = response.safeParse(await dependencies.probe(input));
    if (!parsed.success) return 'unavailable';
    if (parsed.data.status === 401 || parsed.data.kind === 'auth_failed') return 'invalid';
    return parsed.data.ok && parsed.data.kind === 'success' ? 'valid' : 'unavailable';
}

async function verifyCli(input: Input & { target: string }): Promise<Status> {
    const entry = (await targets(input)).find(row => row.target === input.target);
    if (!entry) return 'unavailable';
    const { context, dependencies, signal } = input;
    const read = await dependencies.keys.integrations.hostSecrets({ context, ids: fields(entry).map(field => field.id) }, { signal });
    if (!read.ok) return 'unavailable';
    if (!Object.keys(read.value).length) return 'missing';
    // A catalog cannot choose a destination. Only Jini's default endpoint for an exact protocol id.
    const protocol = modelProtocolSchema.safeParse(entry.provider.providerId).data;
    if (!protocol || protocol === 'azure' || entry.provider.fields || signal?.aborted) return 'unavailable';
    const apiKey = read.value[cliSecretId({ agentId: entry.agentId, envName: entry.provider.envName })];
    return apiKey ? check({ protocol, apiKey }, input) : 'missing';
}

async function verifyConnection(input: Input & { connectionId: string }): Promise<Status> {
    const { dependencies, context, connectionId, signal } = input;
    if (/^(plugin-secret|developer-token|oauth-client)\./.test(connectionId)) return 'missing';
    const found = await dependencies.repo.get({ context, connectionId }, { signal });
    if (!found.ok) return 'unavailable';
    if (!found.value || found.value.status === 'revoked') return 'missing';
    if (found.value.status === 'reconnect_required') return 'invalid';
    const { pluginId } = found.value;
    const provider = await dependencies.provider({ context, pluginId });
    if (!provider || provider.protocol === 'azure') return 'unavailable';
    const service = { ...context, principal: { kind: 'service' as const, serviceId: modelBrokerServiceId } };
    const access = await dependencies.integrations.access({ context: service, pluginId, connectionId }, { signal });
    if (!access.ok || signal?.aborted) return 'unavailable';
    return check({ protocol: provider.protocol, endpoint: provider.endpoint, apiKey: access.value.accessToken }, input);
}

export function credentialTools(dependencies: Dependencies): OmToolDefinition[] {
    return [serviceDefinition({ name: 'credential_list', policy: 'read', schema: page, outputSchema: z.union([cliPage, integrationListSchema]),
        capability: `List credential references and local state without reading secret values.
Use when: Checking what is saved before connecting or replacing a key.
Don't use when: Testing provider acceptance. Use credential_verify.
Arguments: kind connection or cli-provider-key, optional limit and cursor. For CLI keys target filters to a CLI/provider pair.
Returns: items with status and a cursor, null on the final page.
Side effects: None.
Fails when: Credential metadata is unavailable`,
        async invoke(input) {
            try { return await list({ ...input, dependencies }); }
            catch { /* The cause can name saved keys, so it must not leave here. */
                return localFailure({ message: 'Credential inventory unavailable' }); }
        } }),
    serviceDefinition({ name: 'credential_verify', policy: 'read', schema: lookup, outputSchema: result,
        capability: `Verify one saved credential using a read-only provider model listing.
Use when: The owner explicitly asks to test a saved key.
Don't use when: Listing credentials or checking local state. Never pass secret text.
Arguments: kind connection and connectionId, or kind cli-provider-key and target from credential_list.
Returns: status valid, missing, invalid or unavailable.
Side effects: One provider check for supported credentials. No model generation.
Fails when: Unsupported checks and temporary failures return unavailable`,
        async invoke({ value, ...input }) {
            try {
                const status = value.kind === 'connection' ? await verifyConnection({ ...input, dependencies, ...value })
                    : await verifyCli({ ...input, dependencies, ...value });
                return { ok: true, value: { status } };
            } catch { /* Probe exceptions can echo credentials, so the cause must not cross this boundary. */
                return { ok: true, value: { status: 'unavailable' } };
            }
        } })];
}
