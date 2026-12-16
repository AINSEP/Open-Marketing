import { InlineCopy } from './InlineCopy.js';
import { useT } from '@jini-ai/ui';
import type { ReactElement } from "react";
import { ApprovalCard } from "../../../features/approve/index.js";
import { filterList, listStatuses, ListFilter, statusOptions, useListFilter } from "../../../shared/ui/index.js";
import type { FilterableItem } from "../../../shared/ui/index.js";
import type { CreativeMediaModel, GenerationView, AssetView } from "./WorkspaceCanvas.hooks.js";

const generationStatuses = { review: 'review', pending: 'pending', succeeded: 'succeeded', failed: 'failed', unknown: 'unknown' };

 /** Inspect generation evidence or original/rendition relationships from the API snapshot. */
export function CreativeMediaCanvas(props: { readonly model: CreativeMediaModel; readonly target: "creative" | "media-library" }): ReactElement {
  const t = useT();
  const filter = useListFilter();
  const generations = filterList({ items: props.model.generations, query: filter.query, status: filter.status, fieldsOf: generationFields });
  return <>
    {props.target === "creative" ? <>
      <div className="section-heading"><h2>{t("Generation review and outcomes")}</h2></div>
      <p className="muted domain-note">{t("Quote, estimate and actual charge are separate evidence. Submission and durable status recovery await server integration.")}</p>
      <ListFilter controls={filter} options={statusOptions({ statuses: listStatuses({ items: props.model.generations }), t })}
        element="creative-search" empty={generations.length === 0 && props.model.generations.length > 0} />
      <div className="canvas-grid">{generations.map(renderGeneration)}</div>
      {props.model.generations.length === 0 && <p>{t("Your generation requests and results will appear here. Ask the assistant to create an image.")}</p>}
    </> : <>
      <div className="section-heading"><h2>{t("Originals and renditions")}</h2></div>
      <p className="muted domain-note">{t("Inspect provenance and duplicate-import evidence. Upload and crop editing await server integration.")}</p>
      <div className="canvas-grid">{props.model.assets.map(renderAsset)}</div>
      {props.model.assets.length === 0 && <p>{t("Your images and videos will appear here. Ask the assistant to create your first asset.")}</p>}
    </>}
    <p className="domain-note"><InlineCopy template={t("Missing a capability? {plugins} and {account}.")} values={{ "{plugins}": <a href="#plugins">{t("Inspect plugins")}</a>, "{account}": <a href="#connections">{t("connect or reauthenticate an account")}</a> }} /></p>
  </>;
}
function GenerationCard(props: { readonly item: GenerationView }): ReactElement {
  const t = useT();
  return <article className="canvas-card" aria-label={props.item.title}><div className="canvas-card-body">
    <span className="row-status">{t('Outcome: {status}', { status: t(generationStatuses[props.item.status]) })}</span><h3>{props.item.title}</h3><p>{props.item.brief}</p>
    <dl className="domain-facts"><div><dt>{t("Quote")}</dt><dd>{props.item.quoteText}</dd></div><div><dt>{t("Estimated cost")}</dt><dd>{props.item.estimatedText}</dd></div><div><dt>{t("Actual cost")}</dt><dd>{props.item.actualText}</dd></div></dl>
    <p>{props.item.costEvidence}</p><p>{props.item.classificationText}</p>
    {props.item.approval ? <ApprovalCard {...props.item.approval} /> : props.item.status === "review" && <p>{t("Exact review unavailable · request a fresh server card.")}</p>}
  </div></article>;
}
function AssetCard(props: { readonly item: AssetView }): ReactElement {
  const t = useT();
  return <article className="canvas-card" aria-label={props.item.title}><div className="canvas-card-body">
    <span className="row-status">{props.item.originalId ? t("Crop rendition") : t("Original")}</span><h3>{props.item.title}</h3>
    <dl className="domain-facts"><div><dt>{t("Dimensions")}</dt><dd>{props.item.dimensions}</dd></div><div><dt>{t("Original")}</dt><dd>{props.item.originalTitle}</dd></div><div><dt>{t("Observed cost")}</dt><dd>{props.item.costText}</dd></div></dl>
    {props.item.crop && <p>{props.item.crop}</p>}
    <details><summary>{t("Provenance, cost and import evidence")}</summary><p>{props.item.provenance}</p><p>{props.item.costEvidence}</p><p>{props.item.importEvidence}</p><code>{props.item.id}</code>{props.item.originalId && <code>{t('Original: {reference}', { reference: props.item.originalId })}</code>}</details>
  </div></article>;
}
// Array.map callback ABI; renderers only wrap declarative components.
function generationFields(input: { item: GenerationView }): FilterableItem { return { status: input.item.status, text: [input.item.title, input.item.brief] }; }
function renderGeneration(item: GenerationView): ReactElement { return <GenerationCard key={item.id} item={item} />; }
function renderAsset(item: AssetView): ReactElement { return <AssetCard key={item.id} item={item} />; }
