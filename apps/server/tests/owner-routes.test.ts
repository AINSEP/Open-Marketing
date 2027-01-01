import { expect, it, vi } from 'vitest';
import { callContextSchema, neutralCampaignLaunchSchema } from '@open-marketing/contracts';
import { createMemoryCampaignRepo } from '@open-marketing/campaigns';
import { createMemoryConfirmationExchange, createMemorySafetyRepo } from '@open-marketing/safety';
import { handleOwnerRequest, type OwnerServices } from '../src/inbound/owner.js';
import type { HttpRequest } from '../src/ports.js';

function fixture() {
    const context = callContextSchema.parse({
        scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' },
        correlationId: 'correlation', traceId: 'trace',
    });
    const clock = { now: () => 1000 };
    let sequence = 0;
    const ids = { next: () => 'owner-route-' + ++sequence };
    const services: OwnerServices = {
        campaigns: createMemoryCampaignRepo({}),
        safety: createMemorySafetyRepo({ clock, ids, ownerTimezone: 'UTC' }),
        confirmations: createMemoryConfirmationExchange({ clock, ids, async recordAnswer() { return { ok: true, value: undefined }; } }),
    };
    return { context, services, request: (request: HttpRequest) => handleOwnerRequest({ context, services, request }) };
}

it('returns the sandbox agent unavailable envelope before reading a run request body', async () => {
    const readBody = vi.fn(async () => ({ ok: true as const, value: { prompt: 'Fixture prompt' } }));
    expect(await fixture().request({ method: 'POST', path: '/api/runs', readBody })).toStrictEqual({
        status: 503, body: { ok: false, error: { code: 'unavailable', message: 'Sandbox agent unavailable', retryable: false } },
    });
    expect(readBody.mock.calls).toStrictEqual([]);
});

it.each([
    { label: 'with a deadline', retry: { retryAfterSeconds: 7 }, headers: { headers: { 'retry-after': '7' } } },
    { label: 'without a deadline', retry: {}, headers: {} },
])('returns 429 for a retryable campaign read limit $label', async ({ retry, headers }) => {
    const f = fixture();
    const failure = { ok: false, error: { code: 'limit_exceeded', message: 'Campaign page busy', retryable: true, ...retry } } as const;
    const list = vi.spyOn(f.services.campaigns, 'list').mockResolvedValue(failure);
    expect(await f.request({ method: 'GET', path: '/api/campaigns', query: { limit: '100', cursor: 'campaign-cursor' } }))
        .toStrictEqual({ status: 429, body: failure, ...headers });
    expect(list.mock.calls).toStrictEqual([[{ context: f.context, query: { limit: 100, cursor: 'campaign-cursor' } }, undefined]]);
});

it('preserves a deployment-read failure instead of returning an incomplete campaign page', async () => {
    const f = fixture();
    const campaign = neutralCampaignLaunchSchema.parse({
        schemaVersion: 2, operationId: 'draft', name: 'Traffic', objective: 'traffic',
        schedule: { window: { start: 1000, end: 2000 }, timezone: 'UTC' }, audience: { countries: ['US'] },
        ads: [{ creativeId: 'creative', destinationUrl: 'https://example.test/landing' }], creativeDigest: 'a'.repeat(64),
        targets: [{ pluginId: 'fixture-ads', connectionId: 'connection', accountId: 'account',
            dailyBudget: { minorUnits: 100, currency: 'USD' }, expectedExposure: { minorUnits: 100, currency: 'USD' } }],
    });
    const saved = await f.services.campaigns.saveNeutral({ context: f.context, campaign });
    if (!saved.ok) throw new Error(saved.error.message);
    const failure = { ok: false, error: { code: 'unavailable', message: 'Deployment evidence unavailable', retryable: false } } as const;
    const listDeployments = vi.fn(async () => failure);
    f.services.campaignDeployments = listDeployments;
    expect(await f.request({ method: 'GET', path: '/api/campaigns' })).toStrictEqual({ status: 503, body: failure });
    expect(listDeployments.mock.calls).toStrictEqual([[{ context: f.context,
        drafts: [{ campaignId: saved.value.campaignId, draftOperationId: 'draft' }] }, undefined]]);
});

it('bounds snapshot campaign and approval reads and forwards an approval failure', async () => {
    const f = fixture();
    const failure = { ok: false, error: { code: 'unavailable', message: 'Approval store unavailable', retryable: false } } as const;
    const campaigns = vi.spyOn(f.services.campaigns, 'list');
    const approvals = vi.spyOn(f.services.confirmations, 'list').mockResolvedValue(failure);
    const allowance = vi.spyOn(f.services.safety, 'getGenerationAllowanceView');
    expect(await f.request({ method: 'GET', path: '/api/studio/snapshot' })).toStrictEqual({ status: 503, body: failure });
    expect(campaigns.mock.calls).toStrictEqual([[{ context: f.context, query: { limit: 100 } }, undefined]]);
    expect(approvals.mock.calls).toStrictEqual([[{ context: f.context, query: { limit: 50 } }, undefined]]);
    expect(allowance.mock.calls).toStrictEqual([]);
});

it('rejects an invalid attachment query before reading the raw body', async () => {
    const readRawBody = vi.fn(async () => ({ ok: true as const, value: new Uint8Array([1]) }));
    expect(await fixture().request({ method: 'POST', path: '/api/attachments', query: { name: 'image.png', kind: 'unknown' }, readRawBody }))
        .toStrictEqual({ status: 400, body: { ok: false, error: { code: 'invalid_input', message: 'Invalid attachment.', retryable: false } } });
    expect(readRawBody.mock.calls).toStrictEqual([]);
});

it('reports unavailable image upload without consuming a body when no media service is bound', async () => {
    const readRawBody = vi.fn(async () => ({ ok: true as const, value: new Uint8Array([1]) }));
    expect(await fixture().request({ method: 'POST', path: '/api/attachments', query: { name: 'image.png' }, readRawBody }))
        .toStrictEqual({ status: 503, body: { ok: false, error: { code: 'unavailable', message: 'Image upload unavailable', retryable: false } } });
    expect(readRawBody.mock.calls).toStrictEqual([]);
});

it.each(['/api/media', '/api/media/asset'])('returns an explicit unavailable response at %s without a media library', async path => {
    expect(await fixture().request({ method: 'GET', path })).toStrictEqual({
        status: 503, body: { ok: false, error: { code: 'unavailable', message: 'Media unavailable on this server', retryable: false } },
    });
});

it('refuses a sandbox navigation acknowledgement without calling the run service', async () => {
    const f = fixture();
    const unexpected = vi.fn(async () => { throw new Error('Unexpected run service call'); });
    f.services.runs = { start: unexpected, events: unexpected, cancel: unexpected };
    expect(await f.request({ method: 'POST', path: '/api/runs/run-1/navigation' })).toStrictEqual({
        status: 403, rule: 'sandbox_navigation', body: { ok: false, error: { code: 'forbidden', message: 'Sandbox runtime requests no navigation', retryable: false } },
    });
    expect(unexpected.mock.calls).toStrictEqual([]);
});

it('returns a campaign read failure from the snapshot without reading approvals or allowance', async () => {
    const f = fixture();
    const failure = { ok: false, error: { code: 'unavailable', message: 'Campaign store unavailable', retryable: false } } as const;
    const campaigns = vi.spyOn(f.services.campaigns, 'list').mockResolvedValue(failure);
    const approvals = vi.spyOn(f.services.confirmations, 'list');
    const allowance = vi.spyOn(f.services.safety, 'getGenerationAllowanceView');
    expect(await f.request({ method: 'GET', path: '/api/studio/snapshot' })).toStrictEqual({ status: 503, body: failure });
    expect(campaigns.mock.calls).toStrictEqual([[{ context: f.context, query: { limit: 100 } }, undefined]]);
    expect(approvals.mock.calls).toStrictEqual([]);
    expect(allowance.mock.calls).toStrictEqual([]);
});
