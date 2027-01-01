import { handleBudgetAlertsRequest } from '../src/inbound/budget-alerts.js';
/** Automatic budget pause: fake ports and fake fetch only; no campaign, account or webhook is real. */
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import type { CallContext, CampaignKey, Outcome } from '@open-marketing/contracts';
import { alertCandidates, appendAlerts, dailyPacingEvidence, runBudgetPause, writePauseOnBudget, type AlertEvidence, type BudgetPausePorts,
    type CampaignPacingReading } from '../src/alerts/index.js';
import * as metaSource from '../../../content/agent-plugins/meta-ads/io.github.ainsep.openmarketing/src/index.js';
import { bindBudgetPause, type BudgetPauseDependencies } from '../src/composition/budget-pause.js';
import { bindServerDatabase } from '../src/composition/database.js';
import { createFormWorkers } from '../src/composition/workers.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' },
    correlationId: 'pause-correlation', traceId: 'pause-trace', runId: 'pause-run' };
const now = Date.parse('2026-10-03T12:00:00Z');
const campaign: CampaignKey = { pluginId: 'example-ads', accountId: 'account', vendorCampaignId: 'campaign-1' };
const payload = { campaign, localDay: '2026-10-03' };
type Evidence = AlertEvidence['pacing'][number];
function evidence(input: { spent: string; currency?: string; complete?: boolean }): Evidence {
    return { campaign, localDay: payload.localDay, timezone: 'UTC', budgetCurrent: true,
        budget: { kind: 'daily', currency: 'USD', dailyMicros: '10000000', elapsedMonthMicros: null },
        today: { micros: input.spent, currency: input.currency ?? 'USD', complete: input.complete ?? true }, month: null, lifetime: null };
}
const reading = (input: Partial<CampaignPacingReading>): CampaignPacingReading =>
    ({ connectionId: 'connection', status: 'active', evidence: evidence({ spent: '30000000' }), ...input });

/** Fake ports; `readings` are served in order and the last one repeats. */
function ports(required: { readings: CampaignPacingReading[]; paused?: boolean; enabled?: boolean; notifyFails?: boolean }) {
    let sent = false;
    const seen = { pauses: 0, reads: 0, notices: [] as Record<string, unknown>[], messages: [] as string[] };
    const value: BudgetPausePorts = {
        async enabled() { return required.enabled ?? true; },
        async read() { return { ok: true, value: required.readings[Math.min(seen.reads++, required.readings.length - 1)]! }; },
        async pause() { seen.pauses += 1; return required.paused ?? true; },
        async pauseSent() { return sent; },
        async markPauseSent() {
            if (sent) return false;
            sent = true;
            return true;
        },
        async name() { return 'Autumn launch'; },
        async record({ candidate }) { seen.notices.push(candidate); return { ok: true, value: 1 }; },
        async notify({ text }) { seen.messages.push(text); if (required.notifyFails) throw new Error('send failed'); },
    };
    return { seen, value };
}
const run = (value: BudgetPausePorts) => runBudgetPause({ context, payload, operationId: 'operation', now, ports: value });

it('flags only real overspend, never exactly twice the daily budget', () => {
    const flagged = ({ spent }: { spent: string }) => {
        const result = alertCandidates({ now, pendingCards: [], statuses: [], pacing: [evidence({ spent })] });
        return result.ok && result.value.some(candidate => candidate.kind === 'pacing' && candidate.overspent === true);
    };
    expect(flagged({ spent: '20000000' })).toBe(false);
    expect(flagged({ spent: '20000001' })).toBe(true);
});

it('pauses an overspending campaign, records it and sends one message with no link in it', async () => {
    const fake = ports({ readings: [reading({})], notifyFails: true });
    expect(await run(fake.value)).toEqual({ ok: true, value: undefined });
    expect(fake.seen.pauses).toBe(1);
    expect(fake.seen.notices[0]).toMatchObject({ kind: 'budget_pause', outcome: 'paused', campaignName: 'Autumn launch',
        spendMicros: '30000000', budgetMicros: '10000000', currency: 'USD' });
    expect(fake.seen.messages[0]).toContain('Spend: 30.00 USD. Budget: 10.00 USD.');
    expect(fake.seen.messages[0]).not.toContain('http');
});

it('preserves three-decimal currency amounts in the budget pause message', async () => {
    const figures: Evidence = { ...evidence({ spent: '3000', currency: 'KWD' }),
        budget: { kind: 'daily', currency: 'KWD', dailyMicros: '1000', elapsedMonthMicros: null } };
    const fake = ports({ readings: [reading({ evidence: figures })] });
    expect(await run(fake.value)).toEqual({ ok: true, value: undefined });
    expect(fake.seen.messages[0]).toContain('Spend: 0.003 KWD. Budget: 0.001 KWD.');
});

it('alerts on and pauses a campaign whose budget sits on its ad set', async () => {
    const binding = { scope: context.scope, accountId: '1234567890', connectionId: 'connection' };
    const account = { account_id: binding.accountId };
    const responses: Record<string, unknown> = {
        '': { ...account, id: 'act_' + binding.accountId, currency: 'USD', timezone_name: 'UTC' },
        '/campaigns': { data: [{ ...account, id: '201', effective_status: 'ACTIVE' }] },
        '/ads': { data: [] },
        '/adsets': { data: [{ ...account, id: '301', campaign_id: '201', effective_status: 'ACTIVE', daily_budget: '1000', lifetime_budget: '0',
            start_time: '2026-10-01T00:00:00+0000', end_time: '2026-10-30T00:00:00+0000', is_budget_schedule_enabled: false }] },
    };
    const reads = metaSource.createReadCapabilities({ binding, clock: { now: () => now }, async dispatch(input) {
        return { ok: true, value: responses[input.request.endpoint.split('/act_' + binding.accountId)[1]!] };
    } });
    const status = await reads['campaign.status.v1']({ context, connection: { connectionId: 'connection', accountId: binding.accountId }, input: { vendorCampaignIds: ['201'] } });
    if (!status.ok) throw new Error(status.error.code);
    const key: CampaignKey = { pluginId: 'meta-ads', accountId: binding.accountId, vendorCampaignId: '201' };
    const pacing = dailyPacingEvidence({ campaign: key, observation: status.value.campaigns[0]!, observedAt: status.value.observedAt, now,
        partitions: [{ day: payload.localDay, batch: { timezone: 'UTC', currency: 'USD', freshness: 'fresh', complete: true, retrievedAt: now,
            rows: [{ entity: { grain: 'campaign', vendorCampaignId: '201' }, metrics: { spend: '30000000' } }] } } as never] });
    if (!pacing) throw new Error('no pacing evidence');
    const alerts = alertCandidates({ now, pendingCards: [], statuses: [], pacing: [pacing] });
    expect(alerts).toMatchObject({ ok: true, value: [{ kind: 'pacing', overspent: true }] });
    const fake = ports({ readings: [reading({ evidence: pacing })] });
    await runBudgetPause({ context, payload: { campaign: key, localDay: payload.localDay }, operationId: 'operation', now, ports: fake.value });
    expect(fake.seen.pauses).toBe(1);
    expect(fake.seen.notices[0]).toMatchObject({ outcome: 'paused', spendMicros: '30000000', budgetMicros: '10000000' });
});

it('does nothing when the switch is off', async () => {
    const fake = ports({ readings: [reading({})], enabled: false });
    await run(fake.value);
    expect(fake.seen).toMatchObject({ reads: 0, pauses: 0, notices: [], messages: [] });
});

it.each([
    ['already_paused', { status: 'paused' as const }],
    ['ended', { status: 'ended' as const }],
    ['no_longer_over', { evidence: evidence({ spent: '1000000' }) }],
    ['figures_incomplete', { evidence: evidence({ spent: '30000000', complete: false }) }],
    ['other_currency', { evidence: evidence({ spent: '30000000', currency: 'EUR' }) }],
])('leaves the campaign alone and says why: %s', async (reason, change) => {
    const fake = ports({ readings: [reading(change)] });
    expect(await run(fake.value)).toEqual({ ok: true, value: undefined });
    expect(fake.seen.pauses).toBe(0);
    expect(fake.seen.notices[0]).toMatchObject({ outcome: 'not_paused', reason });
    expect(fake.seen.messages).toEqual([]);
});

it('never reports an unconfirmed pause as paused unless a fresh read shows it', async () => {
    const unknown = ports({ readings: [reading({})], paused: false });
    await run(unknown.value);
    expect(unknown.seen.notices[0]).toMatchObject({ outcome: 'not_paused', reason: 'pause_unconfirmed' });
    const confirmed = ports({ readings: [reading({}), reading({ status: 'paused' })], paused: false });
    await run(confirmed.value);
    expect(confirmed.seen.notices[0]).toMatchObject({ outcome: 'paused' });
    expect(confirmed.seen.pauses).toBe(1);
});

it('still says it paused the campaign when recording failed after the pause', async () => {
    const fake = ports({ readings: [reading({}), reading({ status: 'paused', evidence: null })] });
    const record = fake.value.record;
    let failures = 1;
    fake.value.record = async input => failures-- > 0
        ? { ok: false, error: { code: 'unavailable', message: 'storage', retryable: true } } : record(input);
    expect((await run(fake.value)).ok).toBe(false);
    expect(await run(fake.value)).toEqual({ ok: true, value: undefined });
    expect(fake.seen.pauses).toBe(1);
    expect(fake.seen.notices[0]).toMatchObject({ outcome: 'paused' });
    expect(fake.seen.messages[0]).toContain('Open Marketing paused "Autumn launch"');
});

it('does not resend a pause if recording failed and the campaign still reads active', async () => {
    const fake = ports({ readings: [reading({})], paused: false });
    const record = fake.value.record;
    let failures = 1;
    fake.value.record = async input => failures-- > 0
        ? { ok: false, error: { code: 'unavailable', message: 'storage', retryable: true } } : record(input);
    expect((await run(fake.value)).ok).toBe(false);
    expect(await run(fake.value)).toEqual({ ok: true, value: undefined });
    expect(fake.seen.pauses).toBe(1);
    expect(fake.seen.notices[0]).toMatchObject({ outcome: 'not_paused', reason: 'pause_unconfirmed' });
});

it('runs a queued pause through the worker: decode, identity check, one pause', async () => {
    const f = fixture({});
    const fake = ports({ readings: [reading({})] });
    const workers = createFormWorkers({ unit: f.unit, clock: f.clock, ids: f.ids, observer: { observe() {} }, context,
        forms: { async accept() { throw new Error('unused'); } }, schedule: () => () => {},
        budgetPause: { run: input => runBudgetPause({ ...input, now, ports: fake.value }) } });
    await appendAlerts({ ...f, context, candidates: overspend() });
    await workers.processOne();
    await workers.processOne();
    expect(fake.seen.pauses).toBe(1);
    expect(fake.seen.notices).toHaveLength(1);
    await workers.stop({});
    f.native.close();
});

/** Real SQLite notice, settings and job tables; the link is held by a fake sealed store. */
function fixture(_input: Record<string, never>) {
    const native = new Database(':memory:');
    native.exec(readFileSync(new URL('../../../features/jobs/migrations/0001_jobs.sql', import.meta.url), 'utf8'));
    native.exec(readFileSync(new URL('../migrations/0006_alerts.sql', import.meta.url), 'utf8'));
    let sequence = 0;
    const unit = bindServerDatabase({ native, observer: { observe() {} }, context }).unit;
    const clock = { now: () => now };
    const ids = { next: () => 'pause-fixture-' + String(++sequence).padStart(4, '0') };
    const jobs = () => (native.prepare("SELECT COUNT(*) AS count FROM job WHERE operation='alerts.pause'").get() as { count: number }).count;
    return { native, unit, clock, ids, jobs };
}
const overspend = () => {
    const result = alertCandidates({ now, pendingCards: [], statuses: [], pacing: [evidence({ spent: '30000000' })] });
    if (!result.ok) throw new Error(result.error.code);
    return result.value;
};

it('queues one pause per campaign and day, so a campaign turned back on stays on', async () => {
    const f = fixture({});
    await appendAlerts({ ...f, context, candidates: overspend() });
    await appendAlerts({ ...f, context, candidates: overspend() });
    expect(f.jobs()).toBe(1);
    f.native.close();
});

it('queues nothing while the switch is off', async () => {
    const f = fixture({});
    await writePauseOnBudget({ context, unit: f.unit, enabled: false });
    await appendAlerts({ ...f, context, candidates: overspend() });
    expect(f.jobs()).toBe(0);
    f.native.close();
});

it('refuses links the sender does not support and never returns a saved link', async () => {
    const f = fixture({});
    let saved: string | null = null;
    const budget = bindBudgetPause({ ...f, integrations: {
        async hostSecret(): Promise<Outcome<string | null>> { return { ok: true, value: saved }; },
        async setHostSecret({ value }: { value: string | null }): Promise<Outcome<void>> { saved = value; return { ok: true, value: undefined }; },
    } } as unknown as BudgetPauseDependencies);
    const refused = await budget.setLink({ context, notificationLink: 'http://example.com/hook/secret-token' });
    expect(refused).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(JSON.stringify(refused)).not.toContain('secret-token');
    expect(saved).toBeNull();
    const accepted = await budget.setLink({ context, notificationLink: 'https://hooks.slack.com/services/T000/B000/fixture' });
    expect(accepted).toEqual({ ok: true, value: { pauseOnAlert: true, linkConfigured: true } });
    expect(await budget.setLink({ context, notificationLink: 'https://127.0.0.1/hook' }))
        .toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(await budget.setLink({ context, notificationLink: 'https://example.com/hook?token=fixture' }))
        .toEqual({ ok: true, value: { pauseOnAlert: true, linkConfigured: true } });
    expect(saved).toBe('https://example.com/hook?token=fixture');
    expect(await budget.setLink({ context, notificationLink: null })).toEqual({ ok: true, value: { pauseOnAlert: true, linkConfigured: false } });
    f.native.close();
});

it('records weekly pacing as a notice without enqueueing a spend or pause job', async () => {
    const f = fixture({});
    const candidates = alertCandidates({ now, pendingCards: [], statuses: [], pacing: [], weeklyPacing: {
        weekStart: '2026-09-28', timezone: 'UTC', elapsedDays: 5, currency: 'USD', spendMicros: '90000000', capMicros: '100000000',
    } });
    expect(candidates).toMatchObject({ ok: true, value: [{ kind: 'weekly_pacing' }] });
    if (!candidates.ok) throw new Error(candidates.error.code);
    expect(await appendAlerts({ ...f, context, candidates: candidates.value })).toEqual({ ok: true, value: 1 });
    expect(f.native.prepare('SELECT COUNT(*) AS count FROM job').get()).toEqual({ count: 0 });
    f.native.close();
});

it('keeps the saved link private across switch changes and rejects non-owner reads before parsing', async () => {
    const f = fixture({});
    let saved: string | null = null;
    const settings = bindBudgetPause({ ...f, integrations: {
        async hostSecret() { return { ok: true, value: saved }; },
        async setHostSecret({ value }: { value: string | null }) { saved = value; return { ok: true, value: undefined }; },
    } } as unknown as BudgetPauseDependencies);
    const path = '/api/addons/v1/budget-alerts';
    const notificationLink = 'https://example.test/notify';
    const request = { method: 'POST' as const, path: path + '/link', body: { notificationLink } };
    try {
        const foreign = { ...context, scope: { ...context.scope, ownerId: 'other' } };
        expect((await handleBudgetAlertsRequest({ settings, context: foreign, request })).status).toBe(403);
        expect(saved).toBeNull();
        const result = await handleBudgetAlertsRequest({ settings, context, request });
        expect(result).toMatchObject({ status: 200, headers: { 'cache-control': 'no-store' }, body: { value: { linkConfigured: true } } });
        expect(JSON.stringify(result)).not.toContain(notificationLink);
        expect(await handleBudgetAlertsRequest({ settings, context, request: { method: 'POST', path, body: { pauseOnAlert: false } } }))
            .toMatchObject({ body: { value: { pauseOnAlert: false, linkConfigured: true } } });
        const failed = await handleBudgetAlertsRequest({ settings, context, request: { ...request, async readBody() { throw new Error(notificationLink); } } });
        expect(failed.status).toBe(400);
        expect(JSON.stringify(failed)).not.toContain(notificationLink);
        expect(saved).toBe(notificationLink);
        expect(await handleBudgetAlertsRequest({ settings, context, request: { method: 'GET', path } }))
            .toMatchObject({ body: { value: { pauseOnAlert: false, linkConfigured: true } } });
    } finally { f.native.close(); }
});
