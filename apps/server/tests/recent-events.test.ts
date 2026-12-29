import { expect, it, vi } from 'vitest';
import { createRecentEvents } from '../src/recent-events.js';

it('acknowledges a recorded event even when the optional observer fails', () => {
    const captured = vi.fn(() => { throw new Error('Observer unavailable'); });
    const events = createRecentEvents({}, { captured });
    const event = { kind: 'product', name: 'screen.viewed', at: 1, screen: 'settings' };

    expect(events.capture({ event })).toEqual({ ok: true, value: { status: 'recorded' } });
    expect(events.recent({})).toEqual({ items: [event] });
    expect(captured).toHaveBeenCalledExactlyOnceWith({ event });
});
