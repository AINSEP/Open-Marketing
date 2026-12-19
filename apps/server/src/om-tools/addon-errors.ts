import type { Outcome } from '@open-marketing/contracts';

/** Third-party messages never reach addonBoundary's schema-valid failure passthrough.
 * Keep the parsed OM code and retry flag, replacing all content with an OM-owned message.
 */
export function redactAddonOutcome<T>(required: { outcome: Outcome<T> }, optional: { message?: string } = {}): Outcome<T> {
    if (required.outcome.ok) return required.outcome;
    return { ok: false, error: { code: required.outcome.error.code, retryable: required.outcome.error.retryable,
        message: optional.message ?? 'Add-on operation failed. Check its current installation/connection state before another attempt.' } };
}
