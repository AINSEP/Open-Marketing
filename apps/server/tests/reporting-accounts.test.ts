import { expect, it, vi } from 'vitest';
import { createSqliteFixture } from '@open-marketing/om-db/testing';
import { jobTenant } from '@open-marketing/jobs';
import { bindAccountLabel, bindReportingAccount } from '../src/composition/reporting-account.js';
import { readAdPlan } from '../src/composition/ad-results-store.js';
import { capabilityToolName } from '../src/composition/agent-plugin-backends.js';
import type { OmToolDefinition } from '../src/om-tool-types.js';

const context = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner' as const, ownerId: 'owner' },
    correlationId: 'read', traceId: 'trace' };
const accountId = 'account';
const pluginId = 'example';
const connectionId = 'connection';
const ids = { next: () => 'lookup' };

it('requires a unique current discovery match before filling an account or naming it in a review', async () => {
    const account = { scope: context.scope, id: 'binding', pluginId, connectionId, externalAccountId: accountId };
    const items = [account];
    const bindings = { find: async () => ({ ok: true as const, value: account }),
        listAccountBindings: async () => ({ ok: true as const, value: { items, cursor: null } }) };
    const discovery = { accounts: [{ accountId, label: '  Shop  ' }], hasMore: false };
    const invoke = vi.fn(async () => ({ ok: true as const, value: discovery }));
    const tool: OmToolDefinition = { name: 'vendor_example_accounts_discover', connectionOnly: true, policy: 'read', effects: ['read'],
        capability: 'Find accounts', description: 'Find accounts', revision: '1', inputSchema: { type: 'object' }, parse: ({ input }) => ({ ok: true, value: input }), invoke };
    const host = { definitions: async () => ({ ok: true as const, value: [tool] }) };
    const report = bindReportingAccount({ bindings, host, ids });
    const label = bindAccountLabel({ bindings, host, ids });
    expect(await report({ context })).toEqual({ ok: true, value: { account: { pluginId, accountId, connectionId, label: 'Shop' } } });
    expect(invoke).toHaveBeenCalledWith(expect.objectContaining({ input: { connectionId, accountId: null, operationId: 'lookup', arguments: { accountId } } }));
    expect(await label({ context, accountId })).toEqual({ ok: true, value: 'Shop' });
    discovery.hasMore = true;
    expect(await label({ context, accountId })).toEqual({ ok: true, value: accountId });
    items.push({ ...account, id: 'second' });
    expect(await report({ context })).toEqual({ ok: true, value: { account: null } });
    expect(invoke).toHaveBeenCalledTimes(3);
});

it('joins ad receipts only to their scoped paused plan and rejects ambiguous claims', async () => {
    const f = createSqliteFixture({ migrations: [
        'CREATE TABLE job(id,tenant_id,operation,payload); CREATE TABLE job_attempt(job_id,tenant_id,event_type,evidence_id);',
    ] });
    const lookup = { context, unit: f.database, accountId, pluginId, vendorAdId: 'ad', vendorCampaignId: 'campaign' };
    const tenant = jobTenant({ context });
    const tool = capabilityToolName({ pluginId, capabilityId: 'campaign_deploy_paused' });
    function save({ campaignId }: { campaignId: string }) {
        const request = { arguments: { input: { campaignId } }, pausedCampaignCalls: [{ envelope: { operationId: 'call', accountId }, arguments: { tool } }] };
        const job = { operationId: 'deploy', payload: { input: { arguments: { request, intent: 'deploy-paused' } } } };
        f.native.prepare('INSERT INTO job VALUES (?,?,?,?)').run(campaignId, tenant, 'agent-plugin.invoke', JSON.stringify(job));
        const receipt = { operationId: 'call', result: { references: { campaign: 'campaign', 'ad:1': 'ad' }, entityIds: ['ad'] } };
        f.native.prepare('INSERT INTO job_attempt VALUES (?,?,?,?)').run(campaignId, tenant, 'campaign_ack', JSON.stringify(receipt));
    }
    try {
        save({ campaignId: 'plan' });
        expect(await readAdPlan(lookup)).toEqual({ ok: true, value: { campaignId: 'plan', deploymentOperationId: 'deploy' } });
        expect(await readAdPlan({ ...lookup, accountId: 'other' })).toEqual({ ok: true, value: null });
        const insert = f.native.prepare('INSERT INTO job_attempt VALUES (?,?,?,?)');
        const outcome = { operationId: 'call', result: { ok: true, value: {
            status: 'acknowledged', state: 'paused', references: { campaign: 'campaign', ad: 'second' }, entityIds: ['second'],
        } } };
        const second = { ...lookup, vendorAdId: 'second' };
        expect(await readAdPlan(second)).toEqual({ ok: true, value: null });
        insert.run('plan', tenant, 'campaign_outcome', JSON.stringify(outcome));
        expect.soft(await readAdPlan(second)).toEqual({ ok: true, value: { campaignId: 'plan', deploymentOperationId: 'deploy' } });
        expect(await readAdPlan({ ...second, accountId: 'other' })).toEqual({ ok: true, value: null });
        save({ campaignId: 'other-plan' });
        expect(await readAdPlan(lookup)).toMatchObject({ error: { code: 'conflict' } });
        insert.run('plan', tenant, 'campaign_result', JSON.stringify({ version: 999, operationId: 'call', result: {} }));
        expect.soft(await readAdPlan({ ...lookup, vendorAdId: 'unknown' })).toMatchObject({ error: { code: 'unavailable' } });
        expect(await readAdPlan(lookup, { signal: AbortSignal.abort() })).toMatchObject({ error: { code: 'cancelled' } });
    } finally { f.close(); }
});
