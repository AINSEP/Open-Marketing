import { expect, it } from 'vitest';
import type { AddonSummary, CallContext } from '@open-marketing/contracts';
import { needsYouDefinition } from '../src/om-tools/needs-you.js';

const context: CallContext = {
    scope: { ownerId: 'owner', workspaceId: 'workspace' },
    principal: { kind: 'owner', ownerId: 'owner' },
    correlationId: 'needs-you', traceId: 'needs-you',
};
type Sources = Parameters<typeof needsYouDefinition>[0];
type Approval = Extract<Awaited<ReturnType<Sources['confirmations']['list']>>, { ok: true }>['value']['items'][number];
const approval = { cardId: 'approval-1', arguments: { body: 'fixture message' } } as unknown as Approval;
const ad: AddonSummary = {
    id: 'fixture-ads', kind: 'agent-plugin', name: 'Ads', description: '', version: '1',
    revision: '1', enabled: true, accountKinds: ['ad'],
};

function sources(): Sources {
    return {
        confirmations: { async list() { return { ok: true, value: { items: [], cursor: null } }; } },
        integrations: { async list() { return { ok: true, value: { items: [], cursor: null } }; } },
        addons: { async list() { return { ok: true, value: { items: [ad], cursor: null } }; } },
        accountBindings: {
            async find() { throw new Error('No account ID lookup is needed'); },
            async listAccountBindings() { return { ok: true, value: { items: [], cursor: null } }; },
        },
    };
}

it('returns one read-only list with safe identifiers and next steps', async () => {
    const dependencies = sources();
    const tool = needsYouDefinition({
        ...dependencies,
        confirmations: { async list({ query }) {
            expect(query.limit).toBe(20);
            return { ok: true, value: { items: [approval], cursor: 'more-approvals' } };
        } },
        integrations: { async list() { return { ok: true, value: { cursor: null, items: [
            { pluginId: ad.id, connectionId: 'lost', status: 'reconnect_required' },
            { pluginId: ad.id, connectionId: 'new', status: 'saved' },
            { pluginId: ad.id, connectionId: 'bound', status: 'saved' },
            { pluginId: 'fixture-other', connectionId: 'other', status: 'saved' },
        ] } }; } },
        accountBindings: { ...dependencies.accountBindings!, async listAccountBindings() {
            return { ok: true, value: { cursor: null, items: [
                { id: 'binding', scope: context.scope, connectionId: 'bound', externalAccountId: 'private-id', pluginId: ad.id },
            ] } };
        } },
    });
    expect(tool.effects).toEqual(['read']);
    expect(await tool.invoke({ context, input: {} })).toEqual({ ok: true, value: {
        items: [
            { kind: 'approval', cardId: 'approval-1', nextStep: 'Open the approval card and choose yes or no.' },
            { kind: 'reconnect', pluginId: ad.id, connectionId: 'lost', nextStep: 'Reconnect this integration in Settings.' },
            { kind: 'setup', pluginId: ad.id, connectionId: 'new', nextStep: 'Choose an account for this connection in Settings.' },
        ],
        unknownSources: [], truncatedSources: ['approvals'], notices: ['Only part of the list is shown.'],
    } });
});

it('distinguishes unavailable sources from an empty list', async () => {
    const dependencies = sources();
    const empty = await needsYouDefinition(dependencies).invoke({ context, input: {} });
    expect(empty).toEqual({ ok: true, value: {
        items: [], unknownSources: [], truncatedSources: [], notices: ['Nothing is waiting for you.'],
    } });
    const unavailable = await needsYouDefinition({
        ...dependencies, accountBindings: undefined,
        integrations: { async list() { throw new Error('fixture token'); } },
    }).invoke({ context, input: {} });
    expect(unavailable).toEqual({ ok: true, value: {
        items: [], unknownSources: ['integrations', 'accountBindings'], truncatedSources: [],
        notices: ['Some sources could not be checked.'],
    } });
});
