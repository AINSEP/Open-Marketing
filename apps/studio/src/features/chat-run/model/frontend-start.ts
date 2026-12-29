import type { StudioApiPort } from '../../../shared/api/index.js';

type StudioStartResult = Awaited<ReturnType<StudioApiPort['start']>>;

type Attachment = { sessionId?: string; bindToken?: string };
export type ReattachFrontend = (input: { signal: AbortSignal }) => Promise<Required<Attachment> | undefined>;
type PostResult = { attachment: Attachment; result?: StudioStartResult };
type Lifecycle = 'reattaching' | 'resending' | 'reconnect_failed';

function stale(result?: StudioStartResult): boolean {
  return Boolean(result && !result.ok && !result.acceptanceUnknown && result.error.code === 'conflict'
    && result.error.reason === 'frontend_attachment_stale');
}

/** The server marks this refusal only before durable acceptance. Every ambiguous outcome still reconciles through history. */
export async function postWithFrontendRecovery(required: {
  attachment: Attachment;
  post(attachment: Attachment): Promise<StudioStartResult | undefined>;
  reattach?: ReattachFrontend;
  signal: AbortSignal;
  interrupted: Promise<undefined>;
  log(input: { outcome: Lifecycle }): void;
}): Promise<PostResult> {
  const first = await required.post(required.attachment);
  if (!stale(first) || !required.attachment.sessionId || required.signal.aborted)
    return { attachment: required.attachment, result: first };
  required.log({ outcome: 'reattaching' });
  const reconnected = required.reattach?.({ signal: required.signal }).catch(() => { /* The reconnect_failed branch reports this outcome and stops the resend. */ return undefined; });
  const next = reconnected && await Promise.race([required.interrupted, reconnected]);
  if (!next || next.sessionId === required.attachment.sessionId || required.signal.aborted) return reconnectFailed(required);
  required.log({ outcome: 'resending' });
  const result = await required.post(next);
  return stale(result) ? reconnectFailed(required) : { attachment: next, result };
}

function reconnectFailed(required: { attachment: Attachment; log(input: { outcome: Lifecycle }): void }): PostResult {
  required.log({ outcome: 'reconnect_failed' });
  return { attachment: required.attachment, result: { ok: false, error: { code: 'conflict',
    message: 'Couldn’t reconnect to Studio. Your message was not sent.', retryable: false } } };
}
