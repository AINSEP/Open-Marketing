import { useWorkspaceCanvas } from "./WorkspaceCanvas.hooks.js";
import { agentHandle, agentHandleSegment } from '@jini-ai/core/agent-handles';
import type { WorkspaceCanvasProps, WorkspaceCanvasModel, CampaignLaunchReviewProps } from "./WorkspaceCanvas.hooks.js";
import type { StudioMetric, StudioRow } from "../../../shared/api/index.js";
import type { NavigationTarget } from "@open-marketing/contracts";
import type { ReactElement } from "react";
import { CreativeMediaCanvas } from "./CreativeMediaCanvas.js";
import { CampaignSafetyCanvas, CampaignLaunchReview, CampaignLaunchAction, GenerationAllowanceCard } from "./CampaignSafetyCanvas.js";
import { OperationsCanvas } from "./OperationsCanvas.js";
import { CanvasEmptyState } from "./CanvasEmptyState.js";
import { BrandProfile } from "./BrandProfile.js";
import { MediaSharing } from "./MediaSharing.js";
import { useT } from '@jini-ai/ui';
import { PageTabs, PageTabIcon } from '../../../shared/ui/index.js';

/** Domain inspection and grouped launch reviews through the existing server API. */
export function WorkspaceCanvas(props: WorkspaceCanvasProps): ReactElement {
  const t = useT();
  const canvas = useWorkspaceCanvas(props);
  return <section className="workspace-canvas" data-view={props.target}>
    {props.snapshot.mode === "sample" && <div className="preview-notice"><span aria-hidden="true">◈</span><p>{t("Preview workspace. All content and approvals are samples; no external call or spend will run.")}</p></div>}
    {props.target === "workspaces" && <div className="metrics-grid">{canvas.metrics.map(renderMetric)}</div>}
    {props.target === "campaigns" && <div>{canvas.launches.map(renderLaunch)}</div>}
    {props.target === "creative" && <CreativeSections props={props} canvas={canvas} />}
    {props.target === "media-library" && props.api.media
      ? <MediaSharing watch={props.watch} api={props.api as Parameters<typeof MediaSharing>[0]['api']} runtime={props.runtime} />
      : props.target !== "creative" && <CanvasContent props={props} canvas={canvas} />}
  </section>;
}
function CanvasContent({ props, canvas }: { readonly props: WorkspaceCanvasProps; readonly canvas: WorkspaceCanvasModel }) {
  const t = useT();
  const { target } = props;
  if (target === "workspaces") return <OverviewRows rows={canvas.rows} sample={props.snapshot.mode === "sample"} />;
  if (target === "settings" && canvas.generationAllowance && !canvas.campaigns?.allowances.length)
    return <GenerationAllowanceCard allowance={canvas.generationAllowance} />;
  if (target === "measure" && props.snapshot.mode === "connected" && !canvas.operations) return null;
  if (!canvas.emptyState) return <DomainCanvas model={canvas} target={target} />;
  const recorded = recordedLabel({ target, mode: props.snapshot.mode, hasRows: canvas.rows.length > 0 });
  if (recorded !== null) return <SnapshotRows rows={canvas.rows} label={t(recorded)} campaign={campaignActionProps(props)} />;
  if (target === "campaigns" && canvas.launches.length) return null;
  return <CanvasEmptyState model={canvas.emptyState} onOpenChat={props.onOpenChat} />;
}
function campaignActionProps(props: WorkspaceCanvasProps) {
  return props.target === "campaigns" && props.snapshot.mode === "connected" ? props : undefined;
}
function recordedLabel({ target, mode, hasRows }: { target: NavigationTarget; mode: WorkspaceCanvasProps['snapshot']['mode']; hasRows: boolean }) {
  if (!hasRows) return null;
  if (target === 'campaigns') return mode === 'connected' ? 'Recorded campaigns' : '';
  return target === 'activity' && mode === 'connected' ? 'Recorded activity' : null;
}

function OverviewRows({ rows, sample }: { rows: readonly StudioRow[]; sample: boolean }) {
  const t = useT();
  return <SnapshotRows rows={rows} label={t("Workspace overview")} caption={sample ? t("SAMPLE CONTENT") : t("WORKSPACE CONTENT")} />;
}

function SnapshotRows(props: { readonly rows: readonly StudioRow[]; readonly label?: string; readonly caption?: string; readonly campaign?: Pick<WorkspaceCanvasProps, "api" | "runtime"> }) {
  return props.rows.length === 0 ? null : <>
    {props.label && <div className="section-heading"><h2>{props.label}</h2>{props.caption && <span className="muted">{props.caption}</span>}</div>}<div className="canvas-grid">{renderRows(props)}</div>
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
function DomainCanvas(props: { readonly model: WorkspaceCanvasModel; readonly target: Exclude<NavigationTarget, "workspaces"> }): ReactElement {
  const t = useT();
  switch (props.target) {
    case "creative":
    case "media-library": return props.model.creative ? <CreativeMediaCanvas model={props.model.creative} target={props.target} /> : <p role="status">{t("Domain details unavailable")}</p>;
    case "campaigns":
    case "settings": return props.model.campaigns ? <CampaignSafetyCanvas model={props.model.campaigns} target={props.target} /> : <p role="status">{t("Domain details unavailable")}</p>;
    case "measure":
    case "connections":
    case "plugins":
    case "activity": return props.model.operations ? <OperationsCanvas model={props.model.operations} target={props.target} /> : <p role="status">{t("Domain details unavailable")}</p>;
    default: { const exhaustive: never = props.target; throw new Error("Unsupported domain canvas: " + exhaustive); }
  }
}
function renderMetric(metric: StudioMetric) { return <article key={metric.label} className="metric-card" {...agentHandle({ handle: 'overview-metric-' + agentHandleSegment({ value: metric.label }) }, { label: metric.label, role: 'region' })}><span>{metric.label}</span><strong>{metric.value}</strong><p>{metric.detail}</p></article>; }
function renderRows({ rows, campaign }: { rows: readonly StudioRow[]; campaign?: Pick<WorkspaceCanvasProps, "api" | "runtime"> }) {
  const cards: ReactElement[] = [];
  for (const row of rows) {
    cards.push(<article key={row.id} className="canvas-card"><div className="canvas-card-body"><span className="row-status">{row.status}</span>
      <h3>{row.title}</h3><p>{row.detail}</p>
      {campaign && row.deploymentOperationId && <CampaignLaunchAction key={row.deploymentOperationId} {...campaign} campaignId={row.id} deploymentOperationId={row.deploymentOperationId} />}
    </div></article>);
  }
  return cards;
}

function renderLaunch(props: CampaignLaunchReviewProps) { return <CampaignLaunchReview key={props.operationId} {...props} />; }
