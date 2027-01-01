/** Disposable local diagnostics; never approval authority or durable audit evidence. */
import { failedWithCause, captureEventSchema, parseBoundary, recentEventsSchema } from '@open-marketing/contracts';
import type { CaptureEvent, Outcome, RecentEvents } from '@open-marketing/contracts';
import { localFailure } from './composition/local-auth.js';

type Receipt = Outcome<{ status: 'recorded' }>;
type Save = (required: { event: CaptureEvent }) => void | boolean | Promise<boolean | void>;
type Events<T> = {
    capture(input: { event: unknown }): T;
    recent(input: Record<string, never>): RecentEvents;
    dispose(input: Record<string, never>): void;
};

/** One injected buffer per boot. Invalid/oversized events return typed failures; newest evicts oldest.
 * Disposal clears data and stops capture.
 * @example const events = createRecentEvents({}); events.recent({});
 * @complexity O(100) time/space at capacity; each event <=2 KiB, no I/O.
 */
export function createRecentEvents(required: Record<string, never>): Events<Receipt>;
export function createRecentEvents(required: Record<string, never>, optional: { captured?: Save }): Events<Receipt | Promise<Receipt>>;
export function createRecentEvents(_required: Record<string, never>, optional: { captured?: Save } = {}) {
    const items: CaptureEvent[] = [];
    let disposed = false;
    const saved: Receipt = { ok: true, value: { status: 'recorded' } };
    const unavailable = (): Receipt => localFailure({ message: 'Local event capture unavailable' });
    const pending = new Map<string, Promise<Receipt>>();
    const accepted = new Set<string>();
    function append({ event, id }: { event: CaptureEvent; id?: string }): Receipt {
        if (disposed) return unavailable();
        if (id) {
            accepted.add(id);
            if (accepted.size > 500) accepted.delete(accepted.values().next().value!);
        }
        const { errorMessage: _said, eventId: _id, ...listed } = event as CaptureEvent & { errorMessage?: string; eventId?: string };
        items.push(listed as CaptureEvent);
        if (items.length > 100) items.shift();
        return saved;
    }
    function save({ event, id }: { event: CaptureEvent; id?: string }): Receipt | Promise<Receipt> {
        const result = optional.captured?.({ event });
        const finish = ({ ok }: { ok: boolean | void }) => ok === false ? unavailable() : append({ event, id });
        if (!(result instanceof Promise)) return finish({ ok: result });
        const work = result.then(ok => finish({ ok }), error => failedWithCause({ outcome: unavailable(), error }))
            .finally(() => { if (id) pending.delete(id); });
        if (id) pending.set(id, work);
        return work;
    }
    function capture(input: { event: unknown }): Receipt | Promise<Receipt> {
        if (disposed) return localFailure({ message: 'Local events disposed' });
        try {
            const parsed = parseBoundary({ schema: captureEventSchema, input: input.event });
            if (!parsed.ok) return parsed;
            const event = parsed.value;
            const id = 'eventId' in event ? event.eventId : undefined;
            if (!id) return save({ event });
            if (accepted.has(id)) return saved;
            const existing = pending.get(id);
            if (existing) return existing;
            if (pending.size >= 100) return unavailable();
            return save({ event, id });
        } catch (error) { return failedWithCause({ outcome: unavailable(), error }); }
    }
    return { capture,
        recent(_input: Record<string, never>): RecentEvents { return recentEventsSchema.parse({ items }); },
        dispose(_input: Record<string, never>): void { disposed = true; accepted.clear(); pending.clear(); items.length = 0; },
    };
}
