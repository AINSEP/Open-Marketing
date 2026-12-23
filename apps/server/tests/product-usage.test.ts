/** Usage events with fake destinations and a fake settings table; nothing leaves the machine. */
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { ProductAnalyticsPort } from '@jini-ai/core/contracts/observability';
import type { CallContext, ProductEventName, SqlSession } from '@open-marketing/contracts';
import { bindProductUsage } from '../src/composition/product-analytics.js';
import { assistantRunUsage, usageFromRecentEvent } from '../src/product-usage/capture.js';
import { createDestinations, type AnalyticsConnection } from '../src/product-usage/destinations.js';
import { createProductUsage } from '../src/product-usage/usage.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' },
    correlationId: 'usage-correlation', traceId: 'usage-trace', runId: 'usage-run' };
const settled = () => new Promise<void>(resolve => setImmediate(resolve));
const destination = () => ({ capture: vi.fn<ProductAnalyticsPort['capture']>(), identify: vi.fn<ProductAnalyticsPort['identify']>() });

function usageWith(required: { ports: readonly ProductAnalyticsPort[] }, optional: { enabled?: () => boolean; onFailure?: () => void } = {}) {
    const installationId = randomUUID();
    const usage = createProductUsage({ installationId, appVersion: '1.2.3', enabled: optional.enabled ?? (() => true) },
        optional.onFailure ? { onFailure: optional.onFailure } : {});
    usage.bind(required);
    return { usage, installationId };
}

describe('usage events', () => {
    it('reaches every bound destination once, with the install ID and app version', async () => {
        const first = destination();
        const second = destination();
        const { usage, installationId } = usageWith({ ports: [first, second] });
        usage.track({ name: 'campaign_created', properties: { outcome: 'done' } });
        await settled();
        const event = { name: 'campaign_created', userId: installationId, properties: { outcome: 'done', app_version: '1.2.3' } };
        expect(first.capture.mock.calls).toEqual([[event]]);
        expect(second.capture.mock.calls).toEqual([[event]]);
    });

    it('drops an unknown event, an unknown property and a value outside the list', async () => {
        const port = destination();
        const { usage } = usageWith({ ports: [port] });
        usage.track({ name: 'owner_typed_something' as ProductEventName });
        usage.track({ name: 'screen_opened', properties: { screen: 'typed words', title: 'My plan' } });
        await settled();
        expect(port.capture).toHaveBeenCalledTimes(1);
        expect(port.capture.mock.calls[0]?.[0].properties).toEqual({ app_version: '1.2.3' });
    });

    it('sends nothing while sharing is off', async () => {
        const port = destination();
        let enabled = false;
        const { usage } = usageWith({ ports: [port] }, { enabled: () => enabled });
        usage.track({ name: 'app_started' });
        await settled();
        expect(port.capture).not.toHaveBeenCalled();
        enabled = true;
        usage.track({ name: 'app_started' });
        await settled();
        expect(port.capture).toHaveBeenCalledTimes(1);
    });

    it('keeps the action and the other destinations working when one fails', async () => {
        const throwing = destination();
        throwing.capture.mockImplementation(() => { throw new Error('down'); });
        const rejecting = destination();
        rejecting.capture.mockRejectedValue(new Error('down'));
        const working = destination();
        const onFailure = vi.fn();
        const { usage } = usageWith({ ports: [throwing, rejecting, working] }, { onFailure });
        expect(() => usage.track({ name: 'app_started' })).not.toThrow();
        await settled();
        expect(working.capture).toHaveBeenCalledTimes(1);
        expect(onFailure).toHaveBeenCalledTimes(2);
    });

    it('reports opened screens, page crashes and how an assistant turn ended', () => {
        expect(usageFromRecentEvent({ event: { name: 'screen.viewed', kind: 'product', at: 1000, screen: 'campaigns' } }))
            .toEqual({ name: 'screen_opened', properties: { screen: 'campaigns' } });
        const track = vi.fn();
        const observe = assistantRunUsage({ track });
        observe({ status: 'started' });
        observe({ status: 'cancelled' });
        expect(track.mock.calls).toEqual([[{ name: 'assistant_run_started' }],
            [{ name: 'assistant_run_finished', properties: { outcome: 'cancelled' } }]]);
    });
});

function settingsTable(): Pick<SqlSession, 'query'> {
    const rows = new Map<string, string>();
    return { async query<Row extends Record<string, unknown>>({ text, values = [] }: { text: string; values?: unknown[] }) {
        const key = JSON.stringify(values.slice(0, 3));
        if (text.startsWith('INSERT')) rows.set(key, String(values[3]));
        const value = rows.get(key);
        return { rows: (value === undefined ? [] : [{ value_json: value }]) as unknown as Row[], rowCount: null };
    } };
}

it('starts with sharing on and keeps the switch and install ID after a restart', async () => {
    const db = settingsTable();
    const ids = { next: vi.fn(() => randomUUID()) };
    const bind = () => bindProductUsage({ db, context, ids, env: {}, sources: () => undefined });
    const first = await bind();
    expect(first.settings({})).toEqual({ enabled: true });
    await first.setSettings({ enabled: false });
    const second = await bind();
    expect(second.settings({})).toEqual({ enabled: false });
    expect(ids.next).toHaveBeenCalledTimes(1);
});

describe('usage destinations', () => {
    const connection: AnalyticsConnection = { providerPlugin: 'example-analytics', values: { key: 'fake' } };

    it('loads a connected provider once and releases it when it is disconnected', async () => {
        let connections: readonly AnalyticsConnection[] = [connection];
        const dispose = vi.fn(async () => {});
        const port = destination();
        const load = vi.fn(async () => ({ port, dispose }));
        const bind = vi.fn();
        const destinations = createDestinations({ find: async () => connections, load, bind });
        await destinations.refresh();
        await destinations.refresh();
        expect(load).toHaveBeenCalledTimes(1);
        expect(bind.mock.calls).toEqual([[{ ports: [port] }]]);
        connections = [];
        await destinations.refresh();
        expect(bind.mock.lastCall).toEqual([{ ports: [] }]);
        expect(dispose).toHaveBeenCalledTimes(1);
    });

    it('never fails the caller, and tries a failed provider again', async () => {
        const onFailure = vi.fn();
        const load = vi.fn(async (): Promise<never> => { throw new Error('cannot start'); });
        const destinations = createDestinations({ find: async () => [connection], load, bind: vi.fn() }, { onFailure });
        await destinations.refresh();
        await destinations.refresh();
        expect(load).toHaveBeenCalledTimes(2);
        expect(onFailure).toHaveBeenCalledTimes(2);
    });
});
