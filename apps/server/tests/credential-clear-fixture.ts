import { createMemoryCampaignRepo } from '@open-marketing/campaigns';
import type { CallContext, ClockPort, IdPort, ObserverPort, ToolCall } from '@open-marketing/contracts';
import { createMemoryConfirmationExchange, createMemorySafetyRepo } from '@open-marketing/safety';
import { expect, onTestFinished } from 'vitest';
import type { AddonToolDependencies } from '../src/addon-tools.js';
import type { Integrations } from '../src/integrations.js';
import { buildOmToolDefinitions, createOmTools } from '../src/om-tools.js';

/** Uses the production catalog and confirmation exchange with scoped in-memory approval state. */
export function credentialClearFixture(required: {
    context: CallContext; integrations: Integrations; clock: ClockPort; ids: IdPort; observer: ObserverPort;
}) {
    const { context, clock, ids, observer, integrations } = required;
    const confirmations = createMemoryConfirmationExchange({ clock, ids, async recordAnswer() { return { ok: true, value: undefined }; } });
    const services = { confirmations, campaigns: createMemoryCampaignRepo({}), safety: createMemorySafetyRepo({ clock, ids, ownerTimezone: 'UTC' }) };
    const unexpected = async () => { throw new Error('Unexpected add-on effect during credential clear'); };
    const addons: AddonToolDependencies = { integrations, observer, addons: {
        async list() { return { ok: true, value: { items: [], cursor: null } }; },
        describe: unexpected, install: unexpected, setEnabled: unexpected, uninstall: unexpected,
    } };
    const tools = createOmTools({ clock, observer, confirmations,
        authorize({ context: caller }) {
            if (caller.principal.kind === 'owner' && caller.principal.ownerId === context.scope.ownerId
                && caller.scope.ownerId === context.scope.ownerId && caller.scope.workspaceId === context.scope.workspaceId) return { ok: true, value: undefined };
            return { ok: false, error: { code: 'forbidden', message: 'Credential clear fixture scope mismatch', retryable: false } };
        },
        definitions: input => buildOmToolDefinitions({ ...input, services, addons }),
    });
    onTestFinished(() => tools.dispose({}));
    return { tools, async approveClear({ name, input, operationId }: ToolCall) {
        const result = await tools.card({ context, operationId });
        if (!result.ok || !result.value) throw new Error('Expected a pending credential clear card');
        const { cardId, argumentsDigest } = result.value;
        expect(result.value).toMatchObject({ classification: 'destructive', allowedChoices: ['allow', 'cancel'] });
        expect(result.value.arguments).toEqual({ tool: name, input });
        expect(await tools.answer({
            context,
            approver: { kind: 'local_token', ownerId: context.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' },
            response: { cardId, operationId, argumentsDigest, choice: 'allow' },
        })).toEqual({ ok: true, value: undefined });
        expect(await tools.operation({ context, operationId })).toEqual({ ok: true, value: { status: 'completed', operationId, output: { configured: false } } });
    } };
}
