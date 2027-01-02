import { RemixIcon, ViewerEmptyState, useT } from '@jini-ai/ui';
import { agentHandle } from '@jini-ai/core/agent-handles';
import { FetchQueryProvider } from '@jini-ai/ui/fetch-query';
import { Badge, Button, IconButton } from '@jini-ai/ui-kit/react';
import { connectAction, imageAction, mediaLibraryHref, useOverview } from './Overview.hooks.js';
import type { OverviewProps } from './Overview.hooks.js';
import { attachVideoPoster } from './MediaLibrary.hooks.js';
import { GenerationAllowanceLink } from './GenerationLimit.js';
import '../../../shared/ui/page-tabs.css';
import './overview.css';

export function Overview(props: OverviewProps) {
  return <FetchQueryProvider><OverviewContent key={props.snapshot.workspace} {...props} /></FetchQueryProvider>;
}

function OverviewContent(props: OverviewProps) {
  const t = useT();
  const view = useOverview(props);
  return <div className="overview">
    {props.snapshot.mode === 'sample' && <div className="preview-notice"><p>{t('Preview workspace. All content and approvals are samples; no external call or spend will run.')}</p></div>}
    <section aria-labelledby="overview-actions">
      <h2 id="overview-actions">{t('What do you want to do?')}</h2>
      <div className="overview-actions">
        {view.actions.slice(0, 1).map(renderAction)}
        <a href={imageAction.href} className="overview-tile"><ActionCopy {...imageAction} /></a>
        {view.actions.slice(1).map(renderAction)}
        <a href={connectAction.href} className="overview-tile" {...agentHandle({ handle: connectAction.handle }, { label: t(connectAction.label), role: 'link' })}><ActionCopy {...connectAction} /></a>
      </div>
    </section>
    {view.checklist.steps.length > 0 && <GettingStarted checklist={view.checklist} />}
    <section aria-labelledby="overview-campaigns">
      <header className="overview-section-heading"><h2 id="overview-campaigns">{t('Recent campaigns')}</h2><a href="#campaigns">{t('See all campaigns')}</a></header>
      {view.campaigns.length ? <ul className="overview-campaigns">{view.campaigns.map(renderCampaign)}</ul> :
        <ViewerEmptyState><p>{t('No campaigns yet')}</p><Button onPress={view.actions[0]?.press}>{t('Make an ad')}</Button></ViewerEmptyState>}
    </section>
    <RecentMedia view={view} />
    {props.snapshot.mode !== 'unavailable' && <GenerationAllowanceLink allowance={view.allowance} />}
  </div>;
}

type View = ReturnType<typeof useOverview>;
type Action = View['actions'][number];
function renderAction(action: Action) {
  return <Button key={action.label} variant="secondary" className="overview-tile" onPress={action.press}><ActionCopy {...action} /></Button>;
}

function ActionCopy({ label, hint, icon, soon }: (Pick<Action, 'label' | 'hint' | 'icon'> | typeof connectAction | typeof imageAction) & { soon?: string }) {
  const t = useT();
  return <><span className="overview-tile-icon" aria-hidden="true"><RemixIcon name={icon} size={24} /></span><strong>{t(label)}{soon && <> <span className="om-tab-soon">{t(soon)}</span></>}</strong><span>{t(hint)}</span></>;
}

function GettingStarted({ checklist }: { checklist: View['checklist'] }) {
  const t = useT();
  return <section className="overview-checklist" aria-labelledby="overview-checklist">
    <header className="overview-section-heading"><h2 id="overview-checklist">{t('Getting started')}</h2>
      <IconButton variant="ghost" label={t('Dismiss checklist')} onPress={checklist.dismiss}><RemixIcon name="close-line" size={18} /></IconButton></header>
    <ul>{checklist.steps.map(renderSetupStep)}</ul>
  </section>;
}

function renderSetupStep(step: View['checklist']['steps'][number]) {
  return <SetupStep key={step.label} {...step} />;
}

function SetupStep(step: View['checklist']['steps'][number]) {
  const t = useT();
  const { href, label, hint, name } = step;
  // Only the account setup steps publish link handles.
  return <li><a href={href} {...('handle' in step ? agentHandle({ handle: step.handle }, { label: t(label), role: 'link' }) : {})}><RemixIcon name="checkbox-blank-line" size={18} /><span>{t(label, name ? { name } : undefined)}{hint && <small>{t(hint)}</small>}</span><RemixIcon name="arrow-right-s-line" size={16} /></a></li>;
}

function renderCampaign(row: View['campaigns'][number]) {
  return <li key={row.id}><a href={row.href} className="overview-campaign"><strong>{row.title}</strong>{row.channel && <> <span className="overview-campaign-channel">{row.channel}</span></>}{' '}<Badge>{row.status}</Badge></a></li>;
}

function RecentMedia({ view }: { view: View }) {
  const t = useT();
  return <section aria-labelledby="overview-media">
    <header className="overview-section-heading"><h2 id="overview-media">{t('Recent media')}</h2><a href={mediaLibraryHref}>{t('Open Media')}</a></header>
    {view.mediaLoading && <p role="status">{t('Loading media…')}</p>}
    {view.mediaError && <p role="status">{t('Could not load recent media.')}</p>}
    {view.media?.length ? <ul className="overview-media">{view.media.map(renderMedia)}</ul> :
      !view.mediaError && !view.mediaLoading && <ViewerEmptyState><p>{t('No media yet')}</p><a href={mediaLibraryHref}>{t('Upload media')}</a></ViewerEmptyState>}
  </section>;
}

function renderMedia(item: NonNullable<View['media']>[number]) {
  return <li key={item.id}><a href={item.href} aria-label={item.title}>
    {item.video ? <><video src={item.src} preload="metadata" muted aria-hidden="true" onLoadStart={attachVideoPoster} /><span aria-hidden="true"><RemixIcon name="play-circle-line" size={24} /></span></> :
      <img src={item.src} alt="" loading="lazy" />}
    <strong>{item.title}</strong>
  </a></li>;
}
