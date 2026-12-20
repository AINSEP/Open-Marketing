import { z } from 'zod';
import { createSenderDomainVerification } from '@jini-ai/platform/mail';
import type { MailProviderModule, SenderDomainVerificationDeps } from '@jini-ai/platform/mail';
import { fetchTextWithTimeout } from '@jini-ai/platform/fetch-with-timeout';
import type { CallContext, Outcome } from '@open-marketing/contracts';
import type { AgentPluginState } from '../addons.js';
import { resolveAlertSender, type ProviderReaders } from '../alerts/provider-settings.js';
import type { Integrations } from '../integrations.js';
import { pluginBackendCredentialServiceId } from '../integrations.js';
import { serviceDefinition } from '../om-tools/service-definition.js';

type Request = { context: CallContext; pluginId: string; signal?: AbortSignal };
type Provider = { state: AgentPluginState; provider: MailProviderModule };
type Deps = ProviderReaders & {
    load(input: Request): Promise<Outcome<Provider>>;
    current(input: Request & { state: AgentPluginState }): Promise<boolean>;
    integrations: Pick<Integrations, 'access'>;
    fetch: typeof fetch;
};
const address = z.email().max(254);
const providerStates = z.enum(['verified', 'pending', 'failed', 'not_found', 'unsupported', 'unknown']);
const cardOrigins = z.object({ credentialCards: z.array(z.object({ baseUrl: z.url({ protocol: /^https$/ }) })).max(32) });

/** Admit only a plugin-declared HTTPS origin and GET with no body. No redirects and no raw diagnostics. */
function readHttp(input: Request & Provider & { deps: Deps }): SenderDomainVerificationDeps['httpClient'] {
    let remaining = 2;
    return { async send({ request }) {
        const url = new URL(request.url);
        const cards = cardOrigins.safeParse(input.state.metadata);
        const allowed = cards.success && cards.data.credentialCards.some(card => new URL(card.baseUrl).origin === url.origin);
        if (!allowed || url.username || url.password || request.method !== 'GET' || request.body != null || remaining-- <= 0) throw new Error('Mail status request refused');
        if (!await input.deps.current(input)) throw new Error('Mail provider changed');
        const { response, text } = await fetchTextWithTimeout({ url: url.href, timeoutMs: 4_000,
            init: { method: 'GET', headers: request.headers, redirect: 'error', signal: input.signal } },
        { fetch: input.deps.fetch, maxResponseBytes: 256_000 });
        const headers: Record<string, string> = {};
        response.headers.forEach((value, key) => { headers[key] = value; });
        return { status: response.status, headers, bodyText: text };
    } };
}

async function verifySender(input: Request & Provider & { deps: Deps; sender: string; connectionId: string }) {
    const read = createSenderDomainVerification({
        workspaceId: input.context.scope.workspaceId, httpClient: readHttp(input),
        readProviderId: async () => input.provider.id, readSenderEmail: async () => input.sender,
        findProvider: async () => input.provider,
        async resolveCredential() {
            const credential = await input.deps.integrations.access({
                context: { ...input.context, principal: { kind: 'service', serviceId: pluginBackendCredentialServiceId } },
                pluginId: input.pluginId, connectionId: input.connectionId,
            }, { signal: input.signal });
            return credential.ok ? { token: credential.value.accessToken } : null;
        },
    });
    const verdict = await read();
    return providerStates.safeParse(verdict.state).data ?? 'unknown';
}

async function readiness(input: Omit<Request, 'pluginId'> & { deps: Deps }) {
    const configured = await resolveAlertSender({ ...input.deps, context: input.context });
    if (!configured.ok) return configured;
    const sending = 'not_supported' as const;
    const selected = configured.value;
    const sender = address.safeParse(selected?.alertFrom);
    if (!selected || !sender.success) return { ok: true as const, value: { sender: null, pluginId: null, domainStatus: 'not_configured', sending } };
    const { pluginId, connectionId } = selected;
    const loaded = await input.deps.load({ ...input, pluginId });
    const domainStatus = loaded.ok ? await verifySender({ ...input, ...loaded.value, pluginId, connectionId, sender: sender.data }) : 'unknown';
    return { ok: true as const, value: { sender: sender.data, pluginId, domainStatus, sending } };
}

/** Connection/setup is a secret-free projection. This separate admitted vendor read checks only
 * the configured From domain, never sends, and does not disclose credentials or grant consent. */
export function emailReadinessDefinition(deps: Deps) {
    return { ...serviceDefinition({ name: 'om_email_readiness', policy: 'read', schema: z.strictObject({}),
        capability: `Check whether your configured email sender domain is verified.
Use when: You need the From domain's verification status before reviewing a draft.
Don't use when: You only need the saved provider and connection — use om_mail_provider_get instead.
Arguments: The current workspace's provider and From address come from local settings.
Returns: An object with sender, pluginId, domainStatus and sending. Read domainStatus for verification.
Side effects: None; read-only.
Fails when: The saved sender configuration cannot be resolved (unavailable)`,
        invoke: input => readiness({ ...input, deps }) }),
        search: { keywords: ['mail readiness', 'sender domain', 'domain verification', 'email setup'],
            queries: ['Is email set up to send yet?', 'Can you check whether my sending domain is verified?'] } };
}
