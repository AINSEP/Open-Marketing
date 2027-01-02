import { costText, useWorkspaceCanvas } from "./WorkspaceCanvas.hooks.js";
import type { WorkspaceCanvasProps, WorkspaceCanvasModel, CampaignLaunchReviewProps, CreativeMediaModel, OperationsModel } from "./WorkspaceCanvas.hooks.js";
import type { StudioApiPort, StudioRow } from "../../../shared/api/index.js";
import type { NavigationTarget } from "@open-marketing/contracts";
import type { ReactElement, ReactNode } from "react";
import { CreativeMediaCanvas } from "./CreativeMediaCanvas.js";
import { CampaignSafetyActions, CampaignSafetyCanvas, CampaignLaunchReview, CampaignStatus, GenerationAllowanceCard, campaignStatusLabel } from "./CampaignSafetyCanvas.js";
import { OperationsCanvas } from "./OperationsCanvas.js";
import { CanvasEmptyState } from "./CanvasEmptyState.js";
import { GenerationAllowanceLink } from "./GenerationLimit.js";
import { BrandProfile } from "./BrandProfile.js";
import { NewGeneration } from "./NewGeneration.js";
import { JobControls } from "./JobControls.js";
import { MediaSharing } from "./MediaSharing.js";
import { RemixIcon, useI18n, useT } from '@jini-ai/ui';
import { useHashSelection } from '../../../shared/ui/hash-selection.hooks.js';
import { SavedText } from '../../../features/saved-text/index.js';
import { PageTabs, PageTabIcon } from '../../../shared/ui/index.js';
import { CampaignDetail } from './CampaignDetail.js';
import { campaignDates, campaignHref, campaignsHref, dailyAmount, objectives } from './CampaignDetail.rules.js';
import { useCampaignCardActions } from './campaign-card.hooks.js';
import { campaignSummary } from './campaign-card.rules.js';
import { studioAdminKit } from '../../../shared/ui/admin-kit.js';
import { ListFilter } from '../../../shared/ui/ListFilter.js';
import { useListFilter } from '../../../shared/ui/list-filter.hooks.js';
import type { FilterableItem } from '../../../shared/ui/list-filter.rules.js';
import { hasPaidSending } from './allowance.rules.js';
import { useCampaignSelection } from './canvas-selection.hooks.js';

/** Domain inspection and grouped launch reviews through the existing server API. */
export function WorkspaceCanvas(props: WorkspaceCanvasProps): ReactElement {
  const t = useT();
  const canvas = useWorkspaceCanvas(props);
  const campaign = useCampaignSelection({ ...props, rows: canvas.rows });
  return <section className="workspace-canvas" data-view={props.target}>
    {props.snapshot.mode === "sample" && <div className="preview-notice"><span aria-hidden="true">◈</span><p>{t("Preview workspace. All content and approvals are samples; no external call or spend will run.")}</p></div>}
    {campaign.hasSelection && <article className="canvas-card" data-shell-surface="card" ref={campaign.ref} tabIndex={-1} data-selected-campaign="true" data-agent-selection="row" data-agent-selection-id={campaign.selected?.id}>
      {campaign.selected ? <CampaignDetail key={campaign.selected.id} row={campaign.selected} api={props.api} runtime={props.runtime} refresh={campaign.refresh} startEditing={campaign.edit} />
        : <div className="canvas-card-body"><a href={campaignsHref}>{t('Back to campaigns')}</a><p role="status">{t(campaign.loading ? 'Loading campaign…' : 'Campaign not available')}</p></div>}
    </article>}
    {props.target === "campaigns" && <div>{canvas.launches.map(renderLaunch)}</div>}
    {props.target === "activity" && props.snapshot.mode === "connected" && <JobControls api={props.api} runtime={props.runtime} />}
    {props.target === "campaigns" && <CampaignSafetyActions halt={props.haltAction} allowance={props.allowanceAction} />}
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
  if (recorded !== null) return <SnapshotRows rows={rows} label={t(recorded)} campaign={target === "campaigns" && props.snapshot.mode === "connected"} media={props.api.media} />;
  if (target === "campaigns" && canvas.launches.length) return null;
  return <>
    <CanvasEmptyState model={canvas.emptyState} onOpenChat={props.onOpenChat} />
    {target === 'campaigns' && props.snapshot.mode !== 'unavailable' && <GenerationAllowanceLink
      allowance={costText({ money: props.snapshot.allowance.remaining, locale, t })} />}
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

function SnapshotRows(props: { readonly rows: readonly StudioRow[]; readonly label?: string; readonly campaign?: boolean; readonly media?: StudioApiPort["media"] }) {
  const t = useT();
  const { visible, filter } = useListFilter({ items: props.rows, fieldsOf: snapshotRowFields, labelOf: campaignStatusLabel, element: props.campaign ? 'campaigns-search' : 'activity-search' });
  return props.rows.length === 0 ? null : <>
    {props.label && <div className="section-heading"><h2>{props.label}</h2></div>}
    <ListFilter filter={filter} />
    <div className="canvas-grid">{renderRows({ ...props, rows: visible, t })}</div>
  </>;
}
/** A row is found by its visible copy and filtered by the status the server gave it. */
function snapshotRowFields({ item }: { item: StudioRow }): FilterableItem {
  return { status: item.status, text: [item.title, item.detail, item.headline, item.objective] };
}
function CreativeSections({ props, canvas }: { readonly props: WorkspaceCanvasProps; readonly canvas: WorkspaceCanvasModel }) {
  const t = useT();
  const tab = useHashSelection({ page: 'creative', key: 'tab' });
  return <PageTabs page="creative" tabs={[
    { id: 'brand-profile', label: t("Brand profile"), icon: <PageTabIcon path="M4 21V3h16v18 M8 7h8 M8 11h8 M8 15h4" />,
      content: <BrandProfile creative watch={props.watch} api={props.api} runtime={props.runtime} sample={props.snapshot.mode === 'sample'} onOpenChat={props.onOpenChat} /> },
    { id: 'generations', label: t("Generations"), soon: t('Soon'), icon: <PageTabIcon path="m12 3 2 7 7 2-7 2-2 7-2-7-7-2 7-2z" />,
      content: <><NewGeneration api={props.api} runtime={props.runtime} sample={props.snapshot.mode === 'sample'} />
        {canvas.emptyState ? <CanvasEmptyState model={canvas.emptyState} onOpenChat={props.onOpenChat} /> : <DomainCanvas model={canvas} target="creative" />}</> },
    { id: 'saved-text', label: t('Saved text'), content: tab === 'saved-text' && <SavedText api={props.api} runtime={props.runtime} /> },
  ]} />;
}
function DomainCanvas(props: { readonly model: WorkspaceCanvasModel; readonly target: Exclude<NavigationTarget, "workspaces">; readonly action?: ReactNode; readonly paidAction?: ReactNode }): ReactElement {
  const t = useT();
  switch (props.target) {
    case "creative":
    case "activity": return <FilteredCanvas model={props.model} target={props.target} />;
    case "media-library": return props.model.creative ? <CreativeMediaCanvas model={props.model.creative} target={props.target} /> : <p role="status">{t("Domain details unavailable")}</p>;
    case "campaigns":
    case "settings": return props.model.campaigns ? <CampaignSafetyCanvas model={props.model.campaigns} target={props.target} action={props.action} paidAction={props.paidAction} /> : <p role="status">{t("Domain details unavailable")}</p>;
    case "measure":
    case "connections":
    case "plugins": return props.model.operations ? <OperationsCanvas model={props.model.operations} target={props.target} /> : <p role="status">{t("Domain details unavailable")}</p>;
    default: { const exhaustive: never = props.target; throw new Error("Unsupported domain canvas: " + exhaustive); }
  }
}
/** The two evidence lists that carry a search and status filter. */
function FilteredCanvas({ model, target }: { readonly model: WorkspaceCanvasModel; readonly target: "creative" | "activity" }): ReactElement {
  const t = useT();
  if (target === "creative") return model.creative ? <CreativeGenerations model={model.creative} /> : <p role="status">{t("Domain details unavailable")}</p>;
  return model.operations ? <ActivityEvidence model={model.operations} /> : <p role="status">{t("Domain details unavailable")}</p>;
}
/** Search and status filter over the generation list; the canvas renders only the matching rows. */
function CreativeGenerations({ model }: { readonly model: CreativeMediaModel }) {
  const { visible, filter } = useListFilter({ items: model.generations, fieldsOf: generationFields, element: 'creative-search' });
  return <><ListFilter filter={filter} />{!filter.empty && <CreativeMediaCanvas model={{ ...model, generations: visible }} target="creative" />}</>;
}
function generationFields({ item }: { item: CreativeMediaModel['generations'][number] }): FilterableItem {
  return { status: item.status, text: [item.title, item.brief] };
}
/** Search and status filter over the activity evidence. */
function ActivityEvidence({ model }: { readonly model: OperationsModel }) {
  const { visible, filter } = useListFilter({ items: model.activity, fieldsOf: activityFields, element: 'activity-search' });
  return <><ListFilter filter={filter} />{!filter.empty && <OperationsCanvas model={{ ...model, activity: visible }} target="activity" />}</>;
}
function activityFields({ item }: { item: OperationsModel['activity'][number] }): FilterableItem {
  return { status: item.status, text: [item.title, item.detail, item.operationId] };
}
function renderRows({ rows, campaign, media, t }: { rows: readonly StudioRow[]; campaign?: boolean; media?: StudioApiPort["media"]; t: ReturnType<typeof useT> }) {
  const cards: ReactElement[] = [];
  for (const row of rows) {
    cards.push(campaign ? <CampaignListCard key={row.id} row={row} media={media} /> : <article key={row.id} className="canvas-card" data-shell-surface="card" data-agent-selection="row" data-agent-selection-id={row.id}>
      <div className="canvas-card-body"><span className="row-status">{t(row.status)}</span><h3>{t(row.title)}</h3><p>{row.detail}</p></div></article>);
  }
  return cards;
}

const { IconButton } = studioAdminKit.components;

function CampaignListCard({ row, media }: { row: StudioRow; media?: StudioApiPort["media"] }) {
  const { t, locale } = useI18n();
  const actions = useCampaignCardActions({ row });
  const { summary, references } = campaignSummary({ detail: row.detail });
  const objective = row.objective ? t(objectives[row.objective]) : summary;
  const budget = row.dailySpendCap ? t('{amount} per day', { amount: dailyAmount({ cap: row.dailySpendCap, locale }) }) : t('No daily budget');
  const dates = row.schedule ? campaignDates({ schedule: row.schedule, locale }) : t('No dates');
  return <article aria-label={row.title} className="canvas-card campaign-card" data-shell-surface="card" data-agent-selection="row" data-agent-selection-id={row.id}>
    {row.thumbnailId && media && <img className="campaign-card-thumb" src={media.contentUrl({ id: row.thumbnailId })} alt="" />}
    <div className="campaign-card-tools">
      <IconButton variant="ghost" className="om-icon-button" label={t('View {title}', { title: row.title })} attrs={{ 'data-tooltip': t('View') }} onPress={actions.view}><RemixIcon name="eye-line" size={16} /></IconButton>
      {actions.editable && <IconButton variant="ghost" className="om-icon-button" label={t('Edit {title}', { title: row.title })} attrs={{ 'data-tooltip': t('Edit') }} onPress={actions.edit}><RemixIcon name="edit-line" size={16} /></IconButton>}
    </div>
    <div className="canvas-card-body"><CampaignStatus status={row.status} deployed={!!row.deploymentOperationId} />
      <h3><a href={campaignHref(row)} className="campaign-card-title">{row.title}</a></h3>
      {row.headline && <p className="campaign-card-headline">{row.headline}</p>}
      <p className="campaign-card-facts">{objective && <span>{objective}</span>}<span>{budget}</span><span>{dates}</span></p>
      {row.objective && summary && summary !== row.objective && <p className="campaign-card-note">{summary}</p>}
      {references && <details className="campaign-card-refs"><summary>{t('Ad platform IDs')}</summary><code>{references}</code></details>}
    </div>
  </article>;
}

function renderLaunch(props: CampaignLaunchReviewProps) { return <CampaignLaunchReview key={props.operationId} {...props} />; }
