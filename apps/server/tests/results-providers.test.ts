import { expect, it, vi } from 'vitest';
import type { CallContext } from '@open-marketing/contracts';
import { bindResultsProviders } from '../src/composition/results-providers.js';
import type { OmToolDefinition } from '../src/om-tool-types.js';

const scope = { ownerId: 'owner', workspaceId: 'workspace' };
const context: CallContext = { scope, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'request', traceId: 'trace' };
const window = { start: 100, end: 200 };

it('reads declared summaries for bound accounts and keeps one provider failure local', async () => {
    const invoke = vi.fn(async ({ capabilityId }: { capabilityId: string }) => capabilityId === 'traffic.summary.v1'
        ? { ok: true as const, value: { complete: true, timezone: 'UTC', observedAt: 100, totals: { visitors: 5 }, rows: [] } }
        : { ok: false as const, error: { code: 'unavailable' as const, message: 'Private provider details', retryable: true } });
    const definitions = ['traffic.summary.v1', 'sales.summary.v1', 'report.metrics.v1'].map(typedCapability => ({
        typedCapability, sourcePackage: { id: 'fixture-plugin', name: 'Fixture reports' }, policy: 'read',
    }) as OmToolDefinition);
    const binding = { id: 'bound', scope, pluginId: 'fixture-plugin', connectionId: 'connected', externalAccountId: 'bound-account' };
    const read = bindResultsProviders({
        accounts: { async listAccountBindings(input) {
            expect(input.context.scope).toEqual(scope);
            return { ok: true, value: { items: [binding, { ...binding, id: 'other', pluginId: 'other-plugin' }], cursor: null } };
        } },
        plugins: { async definitions() { return { ok: true, value: definitions }; }, invokeCapability: invoke },
    });
    expect(await read({ context, window })).toEqual({
        limited: false,
        items: [
            { kind: 'traffic.summary.v1', name: 'Fixture reports', accountId: 'bound-account', connectionId: 'connected',
                summary: { complete: true, timezone: 'UTC', observedAt: 100, totals: { visitors: 5 }, rows: [] } },
            { kind: 'sales.summary.v1', name: 'Fixture reports', accountId: 'bound-account', connectionId: 'connected', summary: null },
        ],
    });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke).toHaveBeenCalledWith({ context, pluginId: 'fixture-plugin', capabilityId: 'traffic.summary.v1',
        connection: { connectionId: 'connected', accountId: 'bound-account' }, input: { window, limit: 10 } }, { signal: undefined });
});
