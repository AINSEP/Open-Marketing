import { z } from 'zod';
import { expect, it, vi } from 'vitest';
import type { CallContext } from '@open-marketing/contracts';
import type { AccountBindingListPort } from '@open-marketing/workspaces';
import { setupCheckTool } from '../src/composition/setup-check.js';
import { fitsToolOutput } from '../src/om-tool-schema.js';
import { serviceDefinition } from '../src/om-tools/service-definition.js';

it('continues from the last returned account when the byte budget cuts a binding page', async () => {
    const scope = { ownerId: 'owner', workspaceId: 'workspace' };
    const context = { scope } as CallContext;
    const accountIds = Array.from({ length: 90 }, (_, index) => '界'.repeat(250) + String(index).padStart(2, '0'));
    const rows = accountIds.map((externalAccountId, index) => ({
        id: 'binding-' + index, scope, externalAccountId,
        connectionId: 'connection', pluginId: 'fixture',
    }));
    const listAccountBindings: AccountBindingListPort['listAccountBindings'] = async ({ query }) => ({
        ok: true,
        value: { items: rows.slice(rows.findIndex(row => row.id === query.cursor) + 1), cursor: null },
    });
    const tool = setupCheckTool({
        repo: { listAccountBindings },
        plugins: {
            definitions: async () => ({ ok: true, value: [{
                ...serviceDefinition({ name: 'fixture_check', capability: 'Read an account', schema: z.strictObject({}),
                    policy: 'read', invoke: vi.fn() }),
                typedCapability: 'setup.check.v1', sourcePackage: { id: 'fixture', name: 'Fixture' },
            }] }),
            invokeCapability: vi.fn(),
        },
    });
    const first = await tool.invoke({ context, input: {} });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(fitsToolOutput({ value: first.value })).toBe(true);
    const page = first.value as { items: { accountId: string }[]; cursor: string; hasMore: boolean };
    expect(page.hasMore).toBe(true);
    expect(page.items.length).toBeGreaterThan(0);
    const second = await tool.invoke({ context, input: { cursor: page.cursor } });
    expect(second).toMatchObject({ ok: true, value: {
        items: accountIds.slice(page.items.length).map(accountId => ({ accountId })), hasMore: false,
    } });
    expect(page.items.map(row => row.accountId)).toEqual(accountIds.slice(0, page.items.length));
});
