/** Disposable local diagnostics; never approval authority or durable audit evidence. */
import { failedWithCause, captureEventSchema, parseBoundary, recentEventsSchema } from '@open-marketing/contracts';
import type { CaptureEvent, Outcome, RecentEvents } from '@open-marketing/contracts';
import { localFailure } from './composition/local-auth.js';

/** One injected buffer per boot. Invalid/oversized events return typed failures; newest evicts oldest.
 * Disposal clears data and stops capture.
 * @example const events = createRecentEvents({}); events.recent({});
 * @complexity O(100) time/space at capacity; each event <=2 KiB, no I/O.
 */
export function createRecentEvents(_required: Record<string, never>,
    optional: { captured?: (required: { event: CaptureEvent }) => void | boolean | Promise<boolean | void> } = {}) {
    const items: CaptureEvent[] = [];
    let disposed = false;
    type Receipt = Outcome<{ status: 'recorded' }>;
    const saved: Receipt = { ok: true, value: { status: 'recorded' } };
    const unavailable = (): Receipt => localFailure({ message: 'Local event capture unavailable' });
    const pending = new Map<string, Promise<Receipt>>();
    const accepted = new Set<string>();
    function append(event: CaptureEvent): Receipt {
        if (disposed) return unavailable();
        const { errorMessage: _said, eventId: _id, ...listed } = event as CaptureEvent & { errorMessage?: string; eventId?: string };
        items.push(listed as CaptureEvent);
        if (items.length > 100) items.shift();
        return saved;
    }
    function capture(input: { event: unknown }): Receipt {
        if (disposed) return localFailure({ message: 'Local events disposed' });
        try {
            const parsed = parseBoundary({ schema: captureEventSchema, input: input.event });
            if (!parsed.ok) return parsed;
            const result = optional.captured?.({ event: parsed.value });
            if (result instanceof Promise) void result.catch(error => failedWithCause({ outcome: unavailable(), error }));
            return result === false ? unavailable() : append(parsed.value);
        } catch (error) { return failedWithCause({ outcome: unavailable(), error }); }
    }
    async function save(event: CaptureEvent, id?: string): Promise<Receipt> {
        try {
            if (await optional.captured?.({ event }) === false || disposed) return unavailable();
            if (id) {
                accepted.add(id);
                if (accepted.size > 500) accepted.delete(accepted.values().next().value!);
            }
            return append(event);
        } catch (error) { return failedWithCause({ outcome: unavailable(), error }); }
    }
    async function receive({ event }: { event: CaptureEvent }): Promise<Receipt> {
        if (disposed) return unavailable();
        if (event.name !== 'studio.render_crash' && event.name !== 'studio.uncaught_error') return capture({ event });
        const id = event.eventId;
        if (!id) return save(event);
        if (accepted.has(id)) return saved;
        const existing = pending.get(id);
        if (existing) return existing;
        if (pending.size >= 100) return unavailable();
        const work = save(event, id).finally(() => pending.delete(id));
        pending.set(id, work);
        return work;
    }
    return { capture, receive,
        recent(_input: Record<string, never>): RecentEvents { return recentEventsSchema.parse({ items }); },
        dispose(_input: Record<string, never>): void { disposed = true; accepted.clear(); pending.clear(); items.length = 0; },
    };
}
