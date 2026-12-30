/** Pure rules: when failed result fetches are worth telling a person about, and how long to wait. */
import type { AppError, SyncProblem } from '@open-marketing/contracts';

/** One account's standing record: failures count only when nothing succeeded after them. */
export type SyncHistory = { lastSuccessAt: number | null; failingSince: number | null; lastFailureAt: number | null; lastCode: AppError['code'] | null };
export type SyncAssessment = Pick<SyncProblem, 'reason' | 'since' | 'lastSuccessAt' | 'retrying'> & {
  /** Earliest scheduled fetch after a refusal; null keeps the normal schedule. */
  nextAttemptAt: number | null;
};

const SHORTEST_WAIT_MS = 15 * 60_000;
const LONGEST_WAIT_MS = 24 * 3_600_000;
const passing: ReadonlySet<AppError['code']> = new Set(['unavailable', 'limit_exceeded', 'expired', 'cancelled']);

/** A refusal is told at once; anything else only after a full day without one success. */
function failureReason(required: { code: AppError['code'] | null; span: number }): SyncProblem['reason'] | null {
  if (required.code === 'forbidden') return 'access_refused';
  if (required.code === 'unauthenticated') return 'sign_in_expired';
  if (required.span < LONGEST_WAIT_MS) return null;
  return required.code !== null && passing.has(required.code) ? 'platform_unreachable' : 'fetch_failed';
}

/** Failures that still stand: a later sign-in clears the ones before it. */
function standingFailure(required: { history?: SyncHistory; connectedAt: number | null }) {
  const { history, connectedAt } = required;
  if (!history || history.failingSince === null || history.lastFailureAt === null) return null;
  if (connectedAt !== null && connectedAt >= history.lastFailureAt) return null;
  return { since: Math.max(history.failingSince, connectedAt ?? 0), last: history.lastFailureAt, code: history.lastCode };
}

/** The wait doubles with each refused try, from fifteen minutes up to a day.
 * @example assessSync({ history, reconnectRequired: false, connectedAt: null }) @complexity O(1) */
export function assessSync(required: { history?: SyncHistory; reconnectRequired: boolean; connectedAt: number | null }): SyncAssessment | null {
  const failure = standingFailure(required);
  const lastSuccessAt = required.history?.lastSuccessAt ?? null;
  if (required.reconnectRequired)
    return { reason: 'sign_in_expired', since: failure?.since ?? null, lastSuccessAt, retrying: false, nextAttemptAt: null };
  if (!failure) return null;
  const span = failure.last - failure.since;
  const reason = failureReason({ code: failure.code, span });
  if (!reason) return null;
  const refused = reason === 'access_refused' || reason === 'sign_in_expired';
  const wait = Math.min(Math.max(span, SHORTEST_WAIT_MS), LONGEST_WAIT_MS);
  return { reason, since: failure.since, lastSuccessAt, retrying: true, nextAttemptAt: refused ? failure.last + wait : null };
}
