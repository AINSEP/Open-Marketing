import { expect, it, vi } from 'vitest';
import { checkedFrontendFrame } from '../src/features/chat-run/index.js';
import { createProjectionRevisions } from '../src/shared/api/projections.js';

it('admits only named projection hints for the current attachment, even without a chat run', () => {
    const context = { sessionId: 'frontend-1', run: null };
    const frame = { type: 'projection-changed', frontendSessionId: 'frontend-1', projection: 'brand' };
    expect(checkedFrontendFrame({ ...context, input: frame })).toEqual({ ok: true, type: 'projection-changed', projection: 'brand' });
    expect(checkedFrontendFrame({ ...context, input: { ...frame, frontendSessionId: 'frontend-2' } })).toMatchObject({ ok: false });
    expect(checkedFrontendFrame({ ...context, input: { ...frame, projection: 'all' } })).toMatchObject({ ok: false });
    expect(checkedFrontendFrame({ ...context, input: { ...frame, records: [] } })).toMatchObject({ ok: false });
});

it('invalidates only the named projection and disconnects its subscribers', () => {
    const projections = createProjectionRevisions();
    const campaign = vi.fn();
    const brand = vi.fn();
    projections.campaigns.subscribe({ listener: campaign });
    const unsubscribe = projections.brand.subscribe({ listener: brand });
    projections.brand.invalidate();
    expect(brand).toHaveBeenCalledOnce();
    expect(campaign).not.toHaveBeenCalled();
    unsubscribe();
    projections.brand.invalidate();
    expect(brand).toHaveBeenCalledOnce();
    expect(projections.brand.getSnapshot()).toBe(2);
    expect(projections.campaigns.getSnapshot()).toBe(0);
});
