import { expect, it } from 'vitest';
import type { CallContext } from '@open-marketing/contracts';
import type { OwnerServices } from '../src/inbound/owner.js';
import { safetyDefinitions } from '../src/om-tools/safety.js';

it('requires an exact approval for the cap tool from Studio and the assistant', () => {
    const owner: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' },
        principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace' };
    const agent: CallContext = { ...owner, principal: { kind: 'agent', agentInstanceId: 'agent', runId: 'run' } };
    const services = {} as OwnerServices;
    for (const context of [owner, agent]) {
        const definition = safetyDefinitions({ services, context }).find(tool => tool.name === 'om_ad_spend_cap_set');
        expect(definition).toMatchObject({ exactApproval: true, ownerOnly: true, policy: 'write' });
    }
});
