/** @vitest-environment jsdom */
import { createElement } from 'react';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { ConfirmationCard } from '@open-marketing/contracts';
import { createSampleStudioApi, type StudioApiPort } from '../src/shared/api/index.js';
import { AlertsFeed } from '../src/widgets/workspace-canvas/ui/AlertsFeed.js';
import { renderWithStudioUi } from './support/render.js';
import { testRuntime } from './support/runtime.js';

afterEach(cleanup);

it('opens the exact waiting approval and the reconnect screen, then removes resolved rows', async () => {
    const { runtime } = testRuntime();
    const card: ConfirmationCard = { cardId: 'card', operationId: 'operation', argumentsDigest: 'a'.repeat(64),
        arguments: { tool: 'fixture_tool', input: {} }, allowedChoices: ['allow', 'cancel'], classification: 'write',
        reviewTitle: 'Review fixture change', expiresAt: runtime.clock.now({}) + 60000 };
    let answered = false;
    let reconnected = false;
    const connection = { connectionId: 'connection', pluginId: 'fixture-plugin', status: 'reconnect_required' as const };
    const sample = createSampleStudioApi({ runtime });
    const addons = { ...sample.addons!, async integrations() {
        return { ok: true as const, value: { items: reconnected ? [] : [connection, connection], cursor: null } };
    } } satisfies NonNullable<StudioApiPort['addons']>;
    const api = { ...sample, addons,
        async approvalQueue() {
            return { ok: true as const, value: { items: answered ? [] : [card, card], cursor: null } };
        },
        async tool({ call }: Parameters<NonNullable<StudioApiPort['tool']>>[0]) {
            expect(call.name).toBe('om_alerts_list');
            return { ok: true as const, value: { status: 'completed' as const, output: { items: [{ noticeId: 'historical', createdAt: 1000,
                candidate: { kind: 'approval_waiting', cardId: card.cardId }, acknowledgement: null }], cursor: null } } };
        },
        async approvalCard({ cardId }: { cardId: string }) { expect(cardId).toBe(card.cardId); return { ok: true as const, value: card }; },
        async approve({ response }: Parameters<StudioApiPort['approve']>[0]) {
            expect(response).toEqual({ cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' });
            answered = true;
            return { ok: true as const, value: { status: 'recorded' as const } };
        },
    };
    renderWithStudioUi(createElement(AlertsFeed, { api, runtime }));
    const open = await screen.findByRole('button', { name: 'Open approval' });
    expect(screen.getAllByRole('button', { name: 'Open approval' })).toHaveLength(1);
    expect(screen.queryByRole('article', { name: 'Approval waiting' })).toBeNull();
    const reconnect = await screen.findByRole('link', { name: 'Reconnect' });
    expect(reconnect.getAttribute('href')).toBe('#/addons/agent-plugins?tab=installed&setup=fixture-plugin');
    expect(screen.getAllByRole('link', { name: 'Reconnect' })).toHaveLength(1);
    fireEvent.click(open);
    fireEvent.click(await screen.findByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Open approval' })).toBeNull());
    reconnected = true;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh alerts' }));
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Reconnect' })).toBeNull());
});
