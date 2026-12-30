import { useT } from '@jini-ai/ui';
import { useCampaignActivation, type CampaignActivationProps } from "./CampaignActivation.hooks.js";
import { useCampaignOutcome } from "./WorkspaceCanvas.hooks.js";
import type { LaunchOutcomeRow } from "./WorkspaceCanvas.hooks.js";
import type { ReactElement, ReactNode } from "react";
import { allowanceEntries } from "./allowance.rules.js";
import { ApprovalCard } from "../../../features/approve/index.js";
import { ListFilter } from "../../../shared/ui/ListFilter.js";
import { useListFilter } from "../../../shared/ui/list-filter.hooks.js";
import type { FilterableItem } from "../../../shared/ui/list-filter.rules.js";
import type { CampaignSafetyModel, DraftView, AllowanceView, CampaignLaunchReviewProps, GenerationAllowanceView } from "./WorkspaceCanvas.hooks.js";

const draftStatuses = { paused: 'paused' };
const reviewStatuses = { ready: 'ready', blocked: 'blocked', unavailable: 'unavailable' };
const barrierStatuses = { blocked: 'blocked', unconfirmed: 'unconfirmed' };
const stopStatuses = { stopped: 'stopped', pending: 'pending', partial: 'partial', unknown: 'unknown' };

/** Show server draft review, separate halt receipts, or allowance settings without mutations. */
export function CampaignSafetyCanvas(props: { readonly model: CampaignSafetyModel; readonly target: "campaigns" | "settings"; readonly action?: ReactNode; readonly paidAction?: ReactNode }): ReactElement {
  const t = useT();
  const actions = { 'image-generation': props.action, 'paid-sending': props.paidAction };
  if (props.target === "settings") return <AllowanceSettings model={props.model} actions={actions} />;
  return <>
    <div className="section-heading"><h2>{t("Saved campaigns and approvals")}</h2></div>
    <p className="muted domain-note">{t("A locally paused campaign stays here. A campaign paused at an ad platform has been sent but is still off. Turning ads on requires a separate approval.")}</p>
    <CampaignDrafts drafts={props.model.drafts} />
    {props.model.drafts.length === 0 && <p>{t("Your draft campaigns will appear here. Ask the assistant to prepare a draft.")}</p>}
    <section className="domain-section" aria-label={t("Account halt status")}><div className="section-heading"><h2>{t("Account halt status")}</h2></div>
      <p className="muted domain-note">{t("Ads may keep running on the ad platform until it confirms the pause.")}</p>
      <div className="canvas-grid">{props.model.halts.map(renderHalt)}</div>
      {props.model.halts.length === 0 && <p>{t("No halt receipts supplied; remote serving is unconfirmed.")}</p>}
    </section>
    <AllowanceSettings model={props.model} actions={{}} />
  </>;
}

/** Saved drafts with a search and a review-status filter. */
function CampaignDrafts({ drafts }: { readonly drafts: readonly DraftView[] }): ReactElement {
  const { visible, filter } = useListFilter({ items: drafts, fieldsOf: draftFields, element: 'campaign-drafts-search' });
  return <><ListFilter filter={filter} /><div className="canvas-grid">{visible.map(renderDraft)}</div></>;
}
function draftFields({ item }: { item: DraftView }): FilterableItem {
  return { status: item.review, text: [item.title, ...item.reasons] };
}

/** Owner controls on the Campaign safety page; the host supplies the same bound services as the tools. */
export function CampaignSafetyActions(props: { readonly halt?: ReactNode; readonly allowance?: ReactNode }): ReactElement | null {
  const t = useT();
  if (!props.halt && !props.allowance) return null;
  return <section className="domain-section" aria-label={t("Account controls")}><div className="section-heading"><h2>{t("Account controls")}</h2></div>
    <div className="integration-actions account-controls">{props.halt}{props.allowance}</div>
  </section>;
}
function renderAllowance({ item, action }: { item: AllowanceView; action: ReactNode }): ReactElement {
  return <AllowanceCard key={item.id} item={item} action={action} />;
}
function AllowanceSettings(props: { readonly model: CampaignSafetyModel; readonly actions: Readonly<Record<string, ReactNode>> }) {
  const t = useT();
  return <>
    <div className="section-heading"><h2>{t('Daily allowances')}</h2></div>
    {allowanceEntries({ items: props.model.allowances, actions: props.actions }).map(renderAllowance)}
    {props.model.allowances.length === 0 && <p>{t('Your daily allowances and usage will appear here. Ask the assistant to review your settings.')}</p>}
    <p className="domain-note">{t('Neither allowance grants ad-spend authority. Every ad-spend call requires its own exact approval.')}</p>
  </>;
}
function DraftCard(props: { readonly item: DraftView }): ReactElement {
  const t = useT();
  const outcome = useCampaignOutcome({ operationId: props.item.operationId, api: props.item.api, runtime: props.item.runtime });
  return <article className="canvas-card" data-shell-surface="card" aria-label={props.item.title} {...agentHandle({ handle: 'campaign-draft-' + agentHandleSegment({ value: props.item.id }) }, { label: props.item.title, role: 'region' })}><div className="canvas-card-body">
    <span className="row-status" data-review={props.item.review}>{t('{status} · Review: {review}', { status: t(draftStatuses[props.item.status]), review: t(reviewStatuses[props.item.review]) })}</span><h3>{props.item.title}</h3>
    <ul className="domain-evidence">{renderReasons({ reasons: props.item.reasons })}</ul>
    {props.item.approval ? <ApprovalCard key={props.item.approval.card.cardId} {...props.item.approval} /> : <p className="campaign-refusal">{t("Launch approval unavailable · request a ready review and fresh exact card from the server.")}</p>}
    {outcome.available && <section className="launch-outcomes measure-panel" aria-label={t("Launch outcomes")}><h3>{t("Per-vendor launch outcomes")}</h3><p role="status" className="measure-notice">{outcome.status}</p>
      <ul>{outcome.rows.map(renderOutcome)}</ul><div className="integration-actions measure-actions"><button type="button" onClick={outcome.refresh} disabled={outcome.busy}>{t("Refresh launch outcome")}</button><button type="button" onClick={outcome.reconcile} disabled={outcome.busy}>{t("Reconcile deployment (read only)")}</button></div>
    </section>}
  </div></article>;
}
function HaltCard(props: { readonly item: CampaignSafetyModel["halts"][number] }): ReactElement {
  const t = useT();
  return <article className="canvas-card" data-shell-surface="card" aria-label={props.item.account}><div className="canvas-card-body measure-panel"><h3>{props.item.account}</h3>
    <dl className="domain-facts"><div><dt>{t("New actions in Open Marketing")}</dt><dd>{t(barrierStatuses[props.item.localBarrier])}</dd></div><div><dt>{t("Remote stop")}</dt><dd data-remote-stop={props.item.remoteStop}>{t(stopStatuses[props.item.remoteStop])}</dd></div></dl><p className="measure-notice">{props.item.detail}</p>
    <details><summary>{t("Operation and audit evidence")}</summary><code>{t('Operation: {id}', { id: props.item.operationId })}</code><code>{t('Audit: {id}', { id: props.item.auditId })}</code><a href="#activity">{t("Inspect correlated activity")}</a></details>
  </div></article>;
}
function AllowanceCard(props: { readonly item: AllowanceView; readonly action?: ReactNode }): ReactElement {
  const t = useT();
  return <section className="settings-card allowance-card" data-shell-surface="card" aria-label={t(props.item.title)} {...agentHandle({ handle: 'allowance-' + agentHandleSegment({ value: props.item.id }) }, { label: t(props.item.title), role: 'region' })}><h2>{t(props.item.title)}</h2>
    <dl><div><dt>{t('Daily allowance')}</dt><dd>{t('{amount}/day', { amount: props.item.dailyText })}</dd></div><div><dt>{t('Used')}</dt><dd>{props.item.usedText}</dd></div><div><dt>{t('Reservations')}</dt><dd>{props.item.reservedText}</dd></div><div><dt>{t('Remaining')}</dt><dd>{props.item.remainingText}</dd></div><div><dt>{t('Owner timezone')}</dt><dd>{props.item.timezone}</dd></div></dl>
    <p>{t(props.item.reset)}</p><p>{t('Revision outcome: {outcome}', { outcome: t(props.item.revision) })}</p>
    {props.action}
  </section>;
}
/** The connected snapshot supplies these three values even without the optional allowance ledger. */
export function GenerationAllowanceCard(props: { readonly allowance: GenerationAllowanceView; readonly action?: ReactNode }): ReactElement {
  const t = useT();
  return <section className="settings-card allowance-card" data-shell-surface="card" aria-label={t("Generation allowance")} {...agentHandle({ handle: 'allowance-image-generation' }, { label: t('Generation allowance'), role: 'region' })}>
    <h2>{t("Generation allowance")}</h2>
    <dl><div><dt>{t("Daily allowance")}</dt><dd>{t("{amount}/day", { amount: props.allowance.dailyText })}</dd></div>
      <div><dt>{t("Remaining")}</dt><dd>{props.allowance.remainingText}</dd></div>
      <div><dt>{t("Owner timezone")}</dt><dd>{props.allowance.timezone}</dd></div></dl>
    {props.action}
  </section>;
}
// Render scalar lists outside component bodies without defining nested callbacks.
function renderReasons({ reasons }: { reasons: readonly string[] }): ReactElement[] {
  const items: ReactElement[] = [];
  for (const reason of reasons) items.push(<li key={reason}>{reason}</li>);
  return items;
}
function renderDraft(item: DraftView): ReactElement { return <DraftCard key={item.id} item={item} />; }
function renderHalt(item: CampaignSafetyModel["halts"][number]): ReactElement { return <HaltCard key={item.id} item={item} />; }

function renderOutcome(row: LaunchOutcomeRow): ReactElement { return <LaunchOutcome key={row.id} row={row} />; }

function LaunchOutcome({ row }: { row: LaunchOutcomeRow }): ReactElement {
  const t = useT();
  return <li><strong>{row.vendor}</strong><p>{row.connectionId} / {row.accountId ?? t("Unknown account")}</p><span className="integration-status">{t(row.status)}</span><code>{row.id}</code><code>{row.references}</code></li>;
}

/** Session cards supply live authority; retained operation IDs keep outcomes reachable after resolution. */
export function CampaignLaunchReview(props: CampaignLaunchReviewProps): ReactElement {
  const t = useT();
  const outcome = useCampaignOutcome({ operationId: props.operationId, api: props.api, runtime: props.runtime, readOnResolution: !props.approval });
  return <section className="settings-card" data-shell-surface="card" aria-label={t("Campaign launch review")}>{props.approval && <ApprovalCard key={props.approval.card.cardId} {...props.approval} />}
    <section className="launch-outcomes measure-panel" aria-label={t("Launch outcomes")}><h3>{t("Per-vendor launch outcomes")}</h3><p role="status" className="measure-notice">{outcome.status}</p>
      <ul>{outcome.rows.map(renderOutcome)}</ul>{!outcome.cancelled && <div className="integration-actions measure-actions"><button type="button" onClick={outcome.refresh} disabled={outcome.busy}>{t("Refresh launch outcome")}</button><button type="button" onClick={outcome.reconcile} disabled={outcome.busy}>{t("Reconcile deployment (read only)")}</button></div>}
    </section>
  </section>;
}
import { agentHandle, agentHandleSegment } from '@jini-ai/core/agent-handles';

/** The button requests server review. The shared card supplies the owner controls. */
export function CampaignLaunchAction(props: CampaignActivationProps) {
  const t = useT();
  const launch = useCampaignActivation(props);
  const outcome = useCampaignOutcome({ ...props, operationId: launch.operationId });
  return <div className="integration-actions">
    <button type="button" onClick={launch.review} disabled={launch.busy || !!launch.operationId}>{t("Review launch")}</button>
    {launch.card && <ApprovalCard key={launch.card.cardId} card={launch.card} api={props.api} runtime={props.runtime} sample={false} onDecision={outcome.refresh} />}
    {launch.error && <p role="status">{launch.error}</p>}
    {outcome.available && <><p role="status">{outcome.status}</p>
      <button type="button" onClick={outcome.refresh} disabled={outcome.busy}>{t("Refresh launch outcome")}</button>
      <button type="button" onClick={outcome.reconcile} disabled={outcome.busy}>{t("Reconcile deployment (read only)")}</button></>}
  </div>;
}

const statusTones: Readonly<Record<string, string>> = { active: "accent", partial: "warning", unknown: "warning", pending: "warning", denied: "danger", disapproved: "danger" };

const campaignStatusLabels: Readonly<Record<string, string>> = {
  paused: "Paused", active: "Active", draft: "Draft", partial: "Not finished", unknown: "Needs a check", pending: "Sending",
  denied: "Not sent", ended: "Ended", disapproved: "Rejected by the platform",
};

/** The words people read for a stored campaign status, also in the list's Status filter. */
export function campaignStatusLabel({ status }: { status: string }): string {
  return campaignStatusLabels[status] ?? status;
}

export function CampaignStatus({ status, deployed }: { status: string; deployed: boolean }) {
  const t = useT();
  const paused = deployed ? "Paused · at ad platform" : "Paused · saved here only";
  const label = status === "paused" ? paused : campaignStatusLabel({ status });
  return <span className="row-status" data-tone={statusTones[status] ?? "neutral"}>{t(label)}</span>;
}
