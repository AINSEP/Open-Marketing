import { expect, it, vi } from 'vitest';
import { createRecentEvents } from '../src/recent-events.js';

it('withholds acknowledgement when the observer throws', () => {
    const captured = vi.fn(() => { throw new Error('Observer unavailable'); });
    const events = createRecentEvents({}, { captured });
    const event = { kind: 'product', name: 'screen.viewed', at: 1, screen: 'settings' };

    expect(events.capture({ event })).toMatchObject({ ok: false });
    expect(events.recent({})).toEqual({ items: [] });
    expect(captured).toHaveBeenCalledExactlyOnceWith({ event });
});

it('retries a failed save and acknowledges concurrent duplicates only after saving', async () => {
 const saved = Promise.withResolvers<boolean>();
 const captured = vi.fn().mockImplementationOnce(() => { throw Error('offline'); }).mockReturnValue(saved.promise);
 const events = createRecentEvents({}, { captured });
 const event = { kind: 'error', name: 'studio.render_crash', at: 1, screen: 'settings', errorCode: 'render_crash', eventId: 'page-1' } as const;
 expect(await events.capture({ event })).toMatchObject({ ok: false });
 expect(events.recent({}).items).toHaveLength(0);
 const batch = [events.capture({ event }), events.capture({ event })];
 expect(events.recent({}).items).toHaveLength(0);
 saved.resolve(true);
 for (const result of await Promise.all(batch)) expect(result.ok).toBe(true);
 expect((await events.capture({ event })).ok).toBe(true);
 expect(captured).toHaveBeenCalledTimes(2);
 expect(events.recent({}).items).toHaveLength(1);
});

it('also waits for the saver on the direct capture entry point', async () => {
 const captured = vi.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValue(true);
 const events = createRecentEvents({}, { captured });
 const event = { kind: 'error', name: 'studio.render_crash', at: 1, screen: 'settings', errorCode: 'render_crash', eventId: 'direct' };
 expect(await events.capture({ event })).toMatchObject({ ok: false });
 expect(events.recent({}).items).toHaveLength(0);
 expect(await events.capture({ event })).toMatchObject({ ok: true });
 expect(await events.capture({ event })).toMatchObject({ ok: true });
 expect(captured).toHaveBeenCalledTimes(2);
});
