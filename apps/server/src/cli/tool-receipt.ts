/** What the terminal does with a catalog tool's receipt, whichever command or route asked for it. */
import type { Outcome, ToolResult } from '@open-marketing/contracts';
import { answerApproval } from './approval.js';
import { failure, requestOm, routes, type HttpSession } from './http.js';
import type { CliRuntime } from './types.js';

type Session = { session: HttpSession; runtime: CliRuntime };

/** A finished call is passed on. A pending one shows its card here, except in JSON mode, which returns the receipt. */
export async function finishToolCall(required: Session & { json: boolean; dispatched: Outcome<ToolResult> }): Promise<Outcome<unknown>> {
  const { dispatched } = required;
  if (!dispatched.ok || dispatched.value.status !== 'pending' || required.json) return dispatched;
  return continueToolCall({ ...required, receipt: dispatched.value });
}

/** Exact Allow is chosen only after the injected terminal confirmation, never by --json.
 * A pending/unknown receipt remains queryable rather than becoming fabricated completion.
 */
async function continueToolCall(required: Session & { receipt: Extract<ToolResult, { status: 'pending' }> }): Promise<Outcome<unknown>> {
  if (!required.receipt.cardId) return { ok: true, value: required.receipt };
  const answered = await answerApproval({ session: required.session, runtime: required.runtime, cardId: required.receipt.cardId, choice: 'allow' });
  // A local server takes answers only from a signed-in Studio window, so the card waits there.
  if (!answered.ok && answered.error.code === 'unauthenticated') {
    required.runtime.stderr.write({ text: 'Open Studio to answer this card. Nothing has changed yet.\n' });
    return { ok: true, value: required.receipt };
  }
  if (!answered.ok) return answered;
  const operation = await requestOm({ session: required.session, route: routes.toolOperation, id: required.receipt.operationId, signal: required.runtime.signal });
  if (!operation.ok) return operation;
  switch (operation.value.status) {
    case 'completed': return { ok: true, value: { status: 'completed', output: operation.value.output } };
    case 'pending': return { ok: true, value: operation.value };
    case 'failed': return { ok: false, error: operation.value.error };
    case 'unknown': return { ok: false, error: { ...operation.value.error, retryable: false } };
    case 'cancelled': return failure({ code: 'cancelled', message: 'Tool operation cancelled' });
    case 'interrupted': return failure({ code: 'expired', message: 'Tool operation interrupted; request fresh authority' });
    default: { const exhaustive: never = operation.value; return exhaustive; }
  }
}
