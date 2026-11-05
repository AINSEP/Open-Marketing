/** Retained from @jini-ai/chat@0.6.15-rc.2, dist/core/browser/page-actions.js
 * (AINSEP/Jini, Apache-2.0). Only the three effects used by OM remain; object-shaped
 * arguments and OM's timer contract replace the removed package types.
 * Replace when a public Jini effect preserves OM's styling, injected timers and immediate disposal.
 */
import type { TimerPort } from '../../../shared/api/index.js';

export interface PageEffectsRequired {
    readonly reducedMotion: (input: Record<string, never>) => boolean;
    readonly scroll: (input: { element: Element; options: ScrollIntoViewOptions }) => void;
    readonly timers: Pick<TimerPort, 'schedule' | 'cancel'>;
    readonly highlightClass: string;
    readonly fadeAnimationName: string;
    readonly cleanupFallbackMs: number;
}

/** Own one highlight and its timer/listener; scroll honors the host's motion preference.
 * Invalid cleanup deadlines throw before effects. Clearing removes styling immediately.
 * @example const effects = createPageEffects({ reducedMotion, scroll, timers, highlightClass, fadeAnimationName, cleanupFallbackMs });
 * @complexity O(1) time and retained state per operation, one timer/listener per instance.
 */
export function createPageEffects(required: PageEffectsRequired) {
    if (!Number.isFinite(required.cleanupFallbackMs) || required.cleanupFallbackMs < 0)
        throw new Error('Invalid highlight deadline');
    let current: { element: Element; handle: unknown; onEnd: EventListener } | null = null;

    /** Cancel the owned timer and detach the owned fade listener before removing its class. */
    function clearHighlight(_input: Record<string, never>): void {
        if (!current) return;
        const old = current;
        current = null;
        required.timers.cancel({ handle: old.handle });
        old.element.removeEventListener('animationend', old.onEnd);
        old.element.classList.remove(required.highlightClass);
    }

    /** Repeated highlights of the same element retain their original cleanup deadline. */
    function applyHighlight(input: { element: Element }): void {
        const element = input.element;
        if (current?.element === element) return;
        clearHighlight({});
        // Foreign DOM callback ABI: descendant and unrelated animation events cannot clear it.
        const onEnd: EventListener = event => {
            if (event.target === element && (event as AnimationEvent).animationName === required.fadeAnimationName)
                clearHighlight({});
        };
        element.classList.add(required.highlightClass);
        element.addEventListener('animationend', onEnd);
        const handle = required.timers.schedule({ delayMs: required.cleanupFallbackMs, callback: () => {
            // Late callbacks from canceled timers cannot remove a newer highlight.
            if (current?.element === element && current.onEnd === onEnd) clearHighlight({});
        } });
        current = { element, handle, onEnd };
    }

    return { applyHighlight, clearHighlight,
        scrollToElement(input: { element: Element }): void {
            required.scroll({ element: input.element, options: { behavior: required.reducedMotion({}) ? 'auto' : 'smooth', block: 'center' } });
        },
    };
}
