import { useT } from '@jini-ai/ui';
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { campaignActivationName, postGuardName, postGuardSchema, type ApprovalResponse, type ConfirmationCard, type Outcome, type ToolOperation } from "@open-marketing/contracts";
import type { StudioApiPort } from "../../../shared/api/index.js";
import type { StudioRuntime } from "../../../shared/api/index.js";
import { approvalArgumentsText, approvalTitle, useApprovalText } from '../model/approval-text.js';
import { prepareApproval, readApprovalCard } from "../model/rules.js";

export interface ApprovalCardProps { readonly card: ConfirmationCard; readonly api: StudioApiPort; readonly runtime: StudioRuntime; readonly sample: boolean; readonly humanOnly?: boolean; readonly allowLabel?: string; onDecision?(required: { recorded: boolean }): void }
export interface ApprovalButton { readonly choice: ApprovalResponse["choice"]; readonly label: string; readonly onClick: (event?: MouseEvent<HTMLButtonElement>) => Promise<void> }
type CardStatus = "pending" | "submitting" | "recorded" | "done" | "failed" | "expired";
/** Keep deadline/submission effects out of markup; a synchronous ref prevents double-click writes. */
export function useApprovalCard(required: ApprovalCardProps) {
  const t = useApprovalText();
  const studioText = useT();
  const activation = required.card.arguments.tool === campaignActivationName;
  const shareReview = mediaShareReview({ card: required.card });
  const humanOnly = required.humanOnly || activation || Boolean(shareReview);
  const allow = standardAllowLabel({ activation, share: Boolean(shareReview), custom: required.allowLabel, t, studioText });
  const labels = { allow, allow_chat: t("Allow for this chat"), always_allow: t("Always allow"), cancel: t("Cancel") };
  const parsed = useMemo(() => readApprovalCard({ input: required.card }), [required.card]);
  const [status, setStatus] = useState<CardStatus>("pending");
  const locked = useRef(false);
  const submission = useRef<{ controller: AbortController; handle?: unknown } | null>(null);
  useEffect(() => () => {
    if (!submission.current) return;
    submission.current.controller.abort();
    if (submission.current.handle !== undefined) required.runtime.timers.cancel({ handle: submission.current.handle });
  }, [required.runtime]);
  const [now, setNow] = useState(required.runtime.clock.now({}));
  const exposure = useApprovalExposure({ ...required, parsed, now, locked });
  useEffect(() => {
    if (!parsed.ok) return;
    const handle = required.runtime.timers.schedule({ delayMs: Math.max(0, parsed.value.expiresAt - required.runtime.clock.now({})), callback: () => setNow(required.runtime.clock.now({})) });
    return () => required.runtime.timers.cancel({ handle });
  }, [parsed, required.runtime]);
  /** A timed-out reply is not a decision: the durable operation record is the authority. Poll it
   * until it is terminal or the card expires, so a slow but successful dispatch still reads done.
   */
  const reconcile = async (input: { operationId: string; expiresAt: number }): Promise<CardStatus> => {
    const controller = required.runtime.abort();
    submission.current = { controller };
    try {
      while (!controller.signal.aborted) {
        const now = required.runtime.clock.now({});
        if (now >= input.expiresAt) return "expired";
        const read = await required.api.operation({ operationId: input.operationId, signal: controller.signal }).catch(() => undefined);
        if (controller.signal.aborted) break;
        const settled = settledStatus(read);
        if (settled) return settled;
        await required.runtime.timers.wait({ delayMs: Math.min(1000, Math.max(0, input.expiresAt - now)), signal: controller.signal });
      }
    } finally { submission.current = null; }
    return "failed";
  };
  const submit = async (input: { choice: ApprovalResponse["choice"] }): Promise<void> => {
    if (locked.current || !parsed.ok) return;
    const decidedAt = required.runtime.clock.now({});
    const response = prepareApproval({ card: parsed.value, choice: input.choice, now: decidedAt });
    if (!response.ok) { setStatus("expired"); return; }
    locked.current = true; setStatus("submitting");
    required.runtime.track?.({ name: 'approval.clicked' }, { properties: { cardId: parsed.value.cardId, operationId: parsed.value.operationId, choice: input.choice, durationMs: Math.max(0, decidedAt - (exposure.current?.at ?? decidedAt)) } });
    const controller = required.runtime.abort();
    const deadline = Promise.withResolvers<"timeout">();
    const handle = required.runtime.timers.schedule({ delayMs: 15000, callback: () => { controller.abort("timeout"); deadline.resolve("timeout"); } });
    submission.current = { controller, handle };
    const request = required.api.approve({ response: response.value, signal: controller.signal }).catch(() => undefined);
    const result = await Promise.race([request, deadline.promise]);
    required.runtime.timers.cancel({ handle });
    if (result === "timeout") { setStatus(await reconcile({ operationId: parsed.value.operationId, expiresAt: parsed.value.expiresAt })); return; }
    submission.current = null;
    if (controller.signal.aborted) return;
    setStatus(result?.ok ? "recorded" : "failed");
    required.onDecision?.({ recorded: result?.ok === true });
    // An unknown write outcome is read back from the server, never blindly retried.
  };
  const buttons: readonly ApprovalButton[] = parsed.ok ? [...new Set(parsed.value.allowedChoices)].map(choice => ({ choice, label: labels[choice], onClick: async event => { if (!humanOnly || event?.nativeEvent.isTrusted) await submit({ choice }); } })) : [];
  const reviewed = parsed.ok ? parsed.value : undefined;
  const draft = reviewed?.arguments.tool === postGuardName ? postGuardSchema.safeParse(reviewed.arguments.input).data : undefined;
  const expired = parsed.ok && now >= parsed.value.expiresAt;
  return {
    valid: parsed.ok, buttons, draft, reviewTitle: reviewed?.reviewTitle, reviewFacts: reviewed?.reviewFacts, plain: Boolean(shareReview),
    title: resolvedTitle({ parsed, shareReview, t }),
    classification: t(parsed.ok ? parsed.value.classification : "unavailable"), argumentsText: approvalArgumentsText({ card: parsed.ok ? parsed.value : undefined, t }),
    operationId: parsed.ok ? parsed.value.operationId : "", digest: parsed.ok ? parsed.value.argumentsDigest : "",
    disabled: expired || status !== "pending", statusText: statusText({ status, expired, sample: required.sample, t }),
  };
}
/** A readable operation decides the card; pending keeps polling and an unreadable one is not a success. */
function settledStatus(read: Outcome<ToolOperation> | undefined): CardStatus | undefined {
  if (!read?.ok) return "failed";
  if (read.value.status === "pending") return undefined;
  return read.value.status === "completed" ? "done" : "failed";
}
function statusText(required: { status: CardStatus; expired: boolean; sample: boolean; t: ReturnType<typeof useApprovalText> }): string {
  const { t } = required;
  if (required.expired && required.status === "pending") return t('Expired · request a fresh server card');
  switch (required.status) {
    case "recorded": return required.sample ? t('Choice recorded in preview · no external call ran') : t('Choice recorded · awaiting the server action result');
    case "done": return t('Choice recorded · the server action finished');
    case "submitting": return t('Sending your choice…');
    case "failed": return t('Choice could not be confirmed · refresh from the server before retrying');
    case "expired": return t('Expired · request a fresh server card');
    default: return t('Only the choices offered by the server are available.');
  }
}

/** One exposure survives effect replay; a remount is a new exposure. Invalid cards supply no IDs.
 * @complexity O(1) retained state; the existing card deadline drives unanswered expiry.
 */
function useApprovalExposure(required: ApprovalCardProps & { parsed: ReturnType<typeof readApprovalCard>; now: number; locked: { current: boolean } }) {
  const exposure = useRef<{ cardId: string | null; at: number; expired: boolean } | null>(null);
  useEffect(() => {
    try {
      const cardId = required.parsed.ok ? required.parsed.value.cardId : null;
      if (!exposure.current || exposure.current.cardId !== cardId) {
        exposure.current = { cardId, at: required.runtime.clock.now({}), expired: false };
        if (required.parsed.ok) required.runtime.track?.({ name: 'approval.shown' }, { properties: { cardId: required.parsed.value.cardId, operationId: required.parsed.value.operationId } });
        else required.runtime.track?.({ name: 'approval.invalid_card' }, { properties: { errorCode: 'invalid_card' } });
      }
      if (!required.parsed.ok || required.locked.current || exposure.current.expired || required.now < required.parsed.value.expiresAt) return;
      exposure.current.expired = true;
      required.runtime.track?.({ name: 'approval.expired' }, { properties: { cardId: required.parsed.value.cardId, operationId: required.parsed.value.operationId, durationMs: Math.max(0, required.now - exposure.current.at) } });
    } catch { /* Diagnostic clocks/capture never change card authority or deadlines. */ }
  }, [required.card, required.parsed, required.now, required.locked, required.runtime]);
  return exposure;
}

export function mediaShareReview({ card }: { card: ConfirmationCard }): string | undefined {
  const review = card.arguments.review;
  return card.arguments.tool === 'media_share' && typeof review === 'string' ? review : undefined;
}

function standardAllowLabel({ activation, share, custom, t, studioText }: {
  activation: boolean; share: boolean; custom?: string; t: ReturnType<typeof useApprovalText>; studioText: ReturnType<typeof useT>;
}) {
  if (activation) return t('Approve and launch');
  if (share) return studioText('Share');
  return custom ?? t('Allow');
}

function resolvedTitle({ parsed, shareReview, t }: { parsed: ReturnType<typeof readApprovalCard>; shareReview?: string; t: ReturnType<typeof useApprovalText> }) {
  if (!parsed.ok) return t('Card cannot be displayed');
  return shareReview ?? approvalTitle({ classification: parsed.value.classification, t });
}
