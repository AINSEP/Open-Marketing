/** Pause one overspending campaign after reading it again, record what happened, then tell the user's link.
 * Pausing only ever reduces spend; nothing here turns a campaign on. */
import type { CallContext, CampaignKey, CampaignStatusOutput, Outcome } from '@open-marketing/contracts';
import { accountLocalDay, alertFailure, budgetFigures, budgetPauseKey, realOverspend, type AlertCandidate, type PacingEvidence } from './rules.js';
import type { BudgetPausePayload } from './budget-pause-job.js';

export type CampaignPacingReading = { connectionId: string; status: CampaignStatusOutput['campaigns'][number]['status']; evidence: PacingEvidence | null };
export type BudgetPausePorts = {
    enabled(input: { context: CallContext }): Promise<boolean>;
    read(input: { context: CallContext; campaign: CampaignKey }): Promise<Outcome<CampaignPacingReading>>;
    /** True only when the platform readback shows the campaign paused. */
    pause(input: { context: CallContext; campaign: CampaignKey; connectionId: string; operationId: string }): Promise<boolean>;
    /** Whether an earlier try of this job already sent the pause, so a retry can still say we paused it. */
    pauseSent(input: { context: CallContext; operationId: string }): Promise<boolean>;
    /** True only for the caller that claimed the pause. */
    markPauseSent(input: { context: CallContext; operationId: string }): Promise<boolean>;
    name(input: { context: CallContext; campaign: CampaignKey }): Promise<string | null>;
    /** Returns the number of new notices; repeats of one outcome are dropped. */
    record(input: { context: CallContext; candidate: AlertCandidate }): Promise<Outcome<number>>;
    notify(input: { context: CallContext; text: string }): Promise<void>;
};
type Notice = Extract<AlertCandidate, { kind: 'budget_pause' }>;
type Reason = NonNullable<Notice['reason']>;
type Run = { context: CallContext; payload: BudgetPausePayload; operationId: string; now: number; ports: BudgetPausePorts };

/** Why a re-read campaign must be left alone, or null when it is still really over budget. O(1). */
function skipReason(required: { reading: CampaignPacingReading; localDay: string; now: number }): Reason | null {
    const { reading: { status, evidence }, localDay, now } = required;
    if (status === 'paused') return 'already_paused';
    if (status === 'ended') return 'ended';
    if (!evidence) return 'no_current_figures';
    if (evidence.localDay !== localDay || accountLocalDay({ timezone: evidence.timezone, now }) !== localDay) return 'no_longer_over';
    return figureReason({ evidence }) ?? (realOverspend({ evidence }) ? null : 'no_longer_over');
}
function figureReason({ evidence }: { evidence: PacingEvidence }): Reason | null {
    const { spend, currency } = budgetFigures({ evidence });
    if (!spend) return 'no_current_figures';
    if (!spend.complete) return 'figures_incomplete';
    return spend.currency === currency ? null : 'other_currency';
}
/** Figures for the notice and message; spend in another currency is left out. O(1). */
function noticeFigures({ evidence }: { evidence: PacingEvidence | null }) {
    if (!evidence) return {};
    const { spend, limitMicros, currency } = budgetFigures({ evidence });
    return { budgetMicros: limitMicros, currency, ...(spend?.currency === currency ? { spendMicros: spend.micros } : {}) };
}
function money({ micros, currency }: { micros: string; currency: string }): string {
    const amount = BigInt(micros);
    const fraction = String(amount % 1_000_000n).padStart(6, '0').replace(/0+$/, '').padEnd(2, '0');
    return `${amount / 1_000_000n}.${fraction} ${currency}`;
}
function messageText({ notice, now }: { notice: Notice; now: number }): string {
    const name = notice.campaignName ?? 'campaign ' + notice.campaign.vendorCampaignId;
    return `Open Marketing paused "${name}" because it passed its budget. ${figureText(notice)}Time: ${new Date(now).toISOString()}.`;
}
/** A retry after a sent pause may have no current figures; the message then leaves them out. O(1). */
function figureText({ spendMicros, budgetMicros, currency }: Notice): string {
    if (!spendMicros || !budgetMicros || !currency) return '';
    return `Spend: ${money({ micros: spendMicros, currency })}. Budget: ${money({ micros: budgetMicros, currency })}. `;
}
/** Store one outcome; a new "paused" notice also sends the link message, whose failure is ignored. */
async function finish(required: Run & { outcome: Notice['outcome']; reason?: Reason; evidence: PacingEvidence | null }): Promise<Outcome<void>> {
    const { context, payload: { campaign, localDay }, outcome, reason, ports } = required;
    const campaignName = await ports.name({ context, campaign }).catch(() => /* The campaign ID still identifies the notice without a display name. */ null);
    const candidate: Notice = { kind: 'budget_pause', campaign, localDay, outcome, ...(reason ? { reason } : {}),
        dedupKey: budgetPauseKey({ parts: [campaign, localDay, outcome, reason ?? null] }),
        ...(campaignName ? { campaignName: campaignName.slice(0, 200) } : {}), ...noticeFigures(required) };
    const recorded = await ports.record({ context, candidate });
    if (!recorded.ok) return recorded;
    if (outcome === 'paused' && recorded.value > 0)
        await ports.notify({ context, text: messageText({ notice: candidate, now: required.now }) }).catch(() => { /* The pause is already recorded and notification failure must not replay it. */ });
    return { ok: true, value: undefined };
}
/** Missing readings and figures may arrive on a retry; no write has happened, so retrying is safe. */
const retryable: readonly Reason[] = ['no_current_figures', 'status_unavailable'];
async function skip(required: Run & { reason: Reason; evidence: PacingEvidence | null }): Promise<Outcome<void>> {
    const finished = await finish({ ...required, outcome: 'not_paused' });
    if (!finished.ok || !retryable.includes(required.reason)) return finished;
    return alertFailure({ code: 'unavailable', message: 'Campaign figures unavailable before pause' });
}
/** One campaign, one pause attempt. An unconfirmed result is read back once and never re-sent.
 * @example await runBudgetPause({ context, payload, operationId, now, ports })
 * @complexity At most two campaign reads, one pause and one notice. */
export async function runBudgetPause(required: Run): Promise<Outcome<void>> {
    const { context, payload: { campaign, localDay }, ports } = required;
    if (!await ports.enabled({ context })) return { ok: true, value: undefined };
    const reading = await ports.read({ context, campaign });
    if (!reading.ok) return skip({ ...required, reason: 'status_unavailable', evidence: null });
    const { evidence, connectionId } = reading.value;
    const reason = skipReason({ reading: reading.value, localDay, now: required.now });
    if (reason === 'already_paused' && await ports.pauseSent(required)) return finish({ ...required, outcome: 'paused', evidence });
    if (reason) return skip({ ...required, reason, evidence });
    if (await ports.markPauseSent(required) && await confirmPause({ ...required, connectionId })) return finish({ ...required, outcome: 'paused', evidence });
    return finish({ ...required, outcome: 'not_paused', reason: 'pause_unconfirmed', evidence });
}
/** A thrown or unconfirmed pause counts only if a fresh status read shows the campaign paused. */
async function confirmPause(required: Run & { connectionId: string }): Promise<boolean> {
    const { context, payload: { campaign }, connectionId, operationId, ports } = required;
    if (await ports.pause({ context, campaign, connectionId, operationId }).catch(() => /* An ambiguous write needs a status read before it can count as paused. */ false)) return true;
    const after = await ports.read({ context, campaign });
    return after.ok && after.value.status === 'paused';
}
