import { formatMoney, useWorkspaceCanvas } from "./WorkspaceCanvas.hooks.js";
import type { WorkspaceCanvasProps, WorkspaceCanvasModel, CampaignLaunchReviewProps } from "./WorkspaceCanvas.hooks.js";
import type { StudioRow } from "../../../shared/api/index.js";
import type { NavigationTarget } from "@open-marketing/contracts";
import type { ReactElement, ReactNode } from "react";
import { CreativeMediaCanvas } from "./CreativeMediaCanvas.js";
import { CampaignSafetyCanvas, CampaignLaunchReview, CampaignStatus, GenerationAllowanceCard } from "./CampaignSafetyCanvas.js";
import { OperationsCanvas } from "./OperationsCanvas.js";
import { CanvasEmptyState } from "./CanvasEmptyState.js";
import { GenerationAllowanceLink } from "./GenerationLimit.js";
import { BrandProfile } from "./BrandProfile.js";
import { MediaSharing } from "./MediaSharing.js";
import { useI18n, useT } from '@jini-ai/ui';
import { filterList, ListFilter, PageTabs, PageTabIcon, statusOptions, useListFilter } from '../../../shared/ui/index.js';
import type { FilterableItem } from '../../../shared/ui/index.js';
import { CampaignDetail } from './CampaignDetail.js';
import { campaignDates, campaignHref, campaignsHref, dailyAmount, objectives } from './CampaignDetail.rules.js';
import { hasPaidSending } from './allowance.rules.js';
import { useCampaignSelection } from './canvas-selection.hooks.js';

/** Domain inspection and grouped launch reviews through the existing server API. */
export function WorkspaceCanvas(props: WorkspaceCanvasProps): ReactElement {
  const t = useT();
  const canvas = useWorkspaceCanvas(props);
  const campaign = useCampaignSelection({ ...props, rows: canvas.rows });
  return <section className="workspace-canvas" data-view={props.target}>
    {props.snapshot.mode === "sample" && <div className="preview-notice"><span aria-hidden="true">◈</span><p>{t("Preview workspace. All content and approvals are samples; no external call or spend will run.")}</p></div>}
    {campaign.hasSelection && <article className="canvas-card" ref={campaign.ref} tabIndex={-1} data-selected-campaign="true" data-agent-selection="row" data-agent-selection-id={campaign.selected?.id}>
      {campaign.selected ? <CampaignDetail key={campaign.selected.id} row={campaign.selected} api={props.api} runtime={props.runtime} refresh={campaign.refresh} />
        : <div className="canvas-card-body"><a href={campaignsHref}>{t('Back to campaigns')}</a><p role="status">{t(campaign.loading ? 'Loading campaign…' : 'Campaign not available')}</p></div>}
    </article>}
    {props.target === "campaigns" && <div>{canvas.launches.map(renderLaunch)}</div>}
    {props.target === "creative" && <CreativeSections props={props} canvas={canvas} />}
    {props.target === "media-library" && props.api.media
      ? <MediaSharing watch={props.watch} api={props.api as Parameters<typeof MediaSharing>[0]['api']} runtime={props.runtime} />
      : !campaign.hasSelection && props.target !== "creative" && <CanvasContent props={props} canvas={canvas} rows={campaign.rows} />}
  </section>;
}
function CanvasContent({ props, canvas, rows }: { readonly props: WorkspaceCanvasProps; readonly canvas: WorkspaceCanvasModel; rows: readonly StudioRow[] }) {
  const { t, locale } = useI18n();
  const { target } = props;
  if (target === "workspaces") return null;
  if (target === "settings" && (canvas.generationAllowance || canvas.campaigns?.allowances.length || props.paidSendingCard)) return <SettingsAllowances props={props} canvas={canvas} />;
  if (target === "measure" && props.snapshot.mode === "connected" && !canvas.operations) return null;
  if (!canvas.emptyState) return <DomainCanvas model={canvas} target={target} action={props.allowanceAction} paidAction={props.paidSendingAction} />;
  const recorded = recordedLabel({ target, mode: props.snapshot.mode, hasRows: rows.length > 0 });
  if (recorded !== null) return <SnapshotRows rows={rows} label={t(recorded)} campaign={target === "campaigns" && props.snapshot.mode === "connected"} />;
  if (target === "campaigns" && canvas.launches.length) return null;
  return <>
    <CanvasEmptyState model={canvas.emptyState} onOpenChat={props.onOpenChat} />
    {target === 'campaigns' && props.snapshot.mode !== 'unavailable' && <GenerationAllowanceLink
      allowance={formatMoney({ money: props.snapshot.allowance.remaining, locale, t })} />}
  </>;
}
/** The ledger's cards win; the snapshot fallback and the stand-alone Paid sending card fill whatever the ledger leaves out. */
function SettingsAllowances({ props, canvas }: { readonly props: WorkspaceCanvasProps; readonly canvas: WorkspaceCanvasModel }) {
  const ledger = canvas.campaigns?.allowances ?? [];
  const paid = hasPaidSending({ ledger }) ? null : props.paidSendingCard;
  const main = ledger.length ? <DomainCanvas model={canvas} target="settings" action={props.allowanceAction} paidAction={props.paidSendingAction} />
    : canvas.generationAllowance && <GenerationAllowanceCard allowance={canvas.generationAllowance} action={props.allowanceAction} />;
  return <>{main}{paid}</>;
}
function recordedLabel({ target, mode, hasRows }: { target: NavigationTarget; mode: WorkspaceCanvasProps['snapshot']['mode']; hasRows: boolean }) {
  if (!hasRows) return null;
  if (target === 'campaigns') return '';
  return target === 'activity' && mode === 'connected' ? 'Recorded activity' : null;
}

function SnapshotRows(props: { readonly rows: readonly StudioRow[]; readonly label?: string; readonly campaign?: boolean }) {
  const t = useT();
  const filter = useListFilter();
  const rows = filterList({ items: props.rows, query: filter.query, status: filter.status, fieldsOf: rowFields });
  return props.rows.length === 0 ? null : <>
    {props.label && <div className="section-heading"><h2>{props.label}</h2></div>}
    <ListFilter controls={filter} options={statusOptions({ statuses: rowStatuses({ rows: props.rows }), t })}
      element={props.campaign ? 'campaign-rows-search' : 'activity-rows-search'} empty={rows.length === 0} />
    <div className="canvas-grid">{renderRows({ rows, campaign: props.campaign })}</div>
  </>;
}
function CreativeSections({ props, canvas }: { readonly props: WorkspaceCanvasProps; readonly canvas: WorkspaceCanvasModel }) {
  const t = useT();
  return <PageTabs page="creative" tabs={[
    { id: 'brand-profile', label: t("Brand profile"), icon: <PageTabIcon path="M4 21V3h16v18 M8 7h8 M8 11h8 M8 15h4" />,
      content: <BrandProfile watch={props.watch} api={props.api} runtime={props.runtime} sample={props.snapshot.mode === 'sample'} onOpenChat={props.onOpenChat} /> },
    { id: 'generations', label: t("Generations"), icon: <PageTabIcon path="m12 3 2 7 7 2-7 2-2 7-2-7-7-2 7-2z" />,
      content: canvas.emptyState ? <CanvasEmptyState model={canvas.emptyState} onOpenChat={props.onOpenChat} /> : <DomainCanvas model={canvas} target="creative" /> },
  ]} />;
}
function DomainCanvas(props: { readonly model: WorkspaceCanvasModel; readonly target: Exclude<NavigationTarget, "workspaces">; readonly action?: ReactNode; readonly paidAction?: ReactNode }): ReactElement {
  const t = useT();
  switch (props.target) {
    case "creative":
    case "media-library": return props.model.creative ? <CreativeMediaCanvas model={props.model.creative} target={props.target} /> : <p role="status">{t("Domain details unavailable")}</p>;
    case "campaigns":
    case "settings": return props.model.campaigns ? <CampaignSafetyCanvas model={props.model.campaigns} target={props.target} action={props.action} paidAction={props.paidAction} /> : <p role="status">{t("Domain details unavailable")}</p>;
    case "measure":
    case "connections":
    case "plugins":
    case "activity": return props.model.operations ? <OperationsCanvas model={props.model.operations} target={props.target} /> : <p role="status">{t("Domain details unavailable")}</p>;
    default: { const exhaustive: never = props.target; throw new Error("Unsupported domain canvas: " + exhaustive); }
  }
}
function rowFields(input: { item: StudioRow }): FilterableItem {
  return { status: input.item.status.toLowerCase(), text: [input.item.title, input.item.detail, input.item.objective] };
}
function rowStatuses(required: { rows: readonly StudioRow[] }): readonly string[] {
  const seen = new Set<string>();
  const statuses: string[] = [];
  for (const row of required.rows) {
    const status = rowFields({ item: row }).status;
    if (!status || seen.has(status)) continue;
    seen.add(status);
    statuses.push(status);
  }
  return statuses;
}
function renderRows({ rows, campaign }: { rows: readonly StudioRow[]; campaign?: boolean }) {
  const cards: ReactElement[] = [];
  for (const row of rows) {
    cards.push(campaign ? <CampaignListCard key={row.id} row={row} /> : <article key={row.id} className="canvas-card" data-agent-selection="row" data-agent-selection-id={row.id}>
      <div className="canvas-card-body"><span className="row-status">{row.status}</span><h3>{row.title}</h3><p>{row.detail}</p></div></article>);
  }
  return cards;
}

function CampaignListCard({ row }: { row: StudioRow }) {
  const { t, locale } = useI18n();
  return <a href={campaignHref(row)} aria-label={row.title} className="canvas-card campaign-card-link" data-agent-selection="row" data-agent-selection-id={row.id}>
    <div className="canvas-card-body"><CampaignStatus status={row.status} deployed={!!row.deploymentOperationId} />
      <h3>{row.title}</h3>
      <p>{row.objective ? t(objectives[row.objective]) : row.detail}</p>
      {row.objective && row.detail !== row.objective && <p>{row.detail}</p>}
      <p>{row.dailySpendCap ? t('{amount} per day', { amount: dailyAmount({ cap: row.dailySpendCap, locale }) }) : t('Not set')}</p>
      <p>{row.schedule ? campaignDates({ schedule: row.schedule, locale }) : t('Not set')}</p>
    </div>
  </a>;
}

function renderLaunch(props: CampaignLaunchReviewProps) { return <CampaignLaunchReview key={props.operationId} {...props} />; }
