import { expect, it } from 'vitest';
import type { CallContext } from '@open-marketing/contracts';
import { createMemoryConfirmationExchange, createMemorySafetyRepo } from '@open-marketing/safety';
import { createMemoryCampaignRepo } from '@open-marketing/campaigns';
import { createOmTools } from '../src/om-tools.js';
import type { OwnerServices } from '../src/inbound/owner.js';
import { safetyDefinitions } from '../src/om-tools/safety.js';

const owner: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' },
        principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace' };
const agent: CallContext = { ...owner, runId: 'run', principal: { kind: 'agent', agentInstanceId: 'agent', runId: 'run' } };

it('requires an exact approval for the cap tool from Studio and the assistant', () => {
    const services = {} as OwnerServices;
    for (const context of [owner, agent]) {
        const definition = safetyDefinitions({ services, context }).find(tool => tool.name === 'om_ad_spend_cap_set');
        expect(definition).toMatchObject({ exactApproval: true, ownerOnly: true, policy: 'write' });
    }
});

it.each([owner, agent])('applies the cap requested by $principal.kind only after exact approval', async context => {
    let sequence = 0;
    const clock = { now: () => 1000 };
    const ids = { next: () => 'cap-' + ++sequence };
    const confirmations = createMemoryConfirmationExchange({ clock, ids, async recordAnswer() { return { ok: true, value: undefined }; } });
    const services: OwnerServices = { confirmations, campaigns: createMemoryCampaignRepo({}), safety: createMemorySafetyRepo({ clock, ids, ownerTimezone: 'UTC' }) };
    const tools = createOmTools({ clock, confirmations, observer: { observe() {} }, authorize: () => ({ ok: true, value: undefined }),
        definitions: async ({ context }) => ({ ok: true, value: safetyDefinitions({ context, services }) }) });
    const daily = { currency: 'USD', minorUnits: 500 };
    const limits = { daily, weekly: { ...daily, minorUnits: 2500 }, monthly: { ...daily, minorUnits: 8000 } };
    const call = { name: 'om_ad_spend_cap_set', operationId: 'set-cap', input: { ...limits, revision: 0 } };
    const read = (operationId: string) => tools.dispatch({ context: owner, call: { name: 'om_ad_spend_cap_get', operationId, input: {} } });
    try {
        const pending = await tools.dispatch({ context, call });
        expect(pending).toMatchObject({ ok: true, value: { status: 'pending' } });
        const card = await tools.card({ context: owner, operationId: call.operationId });
        if (!card.ok || !card.value) throw new Error('Missing cap review');
        const { cardId, operationId, argumentsDigest } = card.value;
        expect(card.value).toMatchObject({ operationId: call.operationId, arguments: { tool: call.name, input: call.input } });
        expect(pending).toMatchObject({ value: { cardId } });
        expect(await read('before')).toMatchObject({ ok: true, value: { status: 'completed', output: { cap: null } } });
        const approver = { kind: 'local_token' as const, ownerId: owner.scope.ownerId, deviceId: 'device', tokenId: 'fixture' };
        expect(await tools.answer({ context: owner, approver, response: { cardId, operationId, argumentsDigest, choice: 'allow' } })).toMatchObject({ ok: true });
        expect(await read('after')).toMatchObject({ ok: true, value: { status: 'completed', output: { cap: { ...limits, revision: 1 } } } });
    } finally { await tools.dispose({}); }
});
