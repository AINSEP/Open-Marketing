import { Suspense, useState, type ReactNode } from 'react';
import { createPendingParts, PendingPartsContext, usePendingPart } from './pending-parts.hooks.js';
import { useStudioTooltips } from './Tooltips.hooks.js';
import { agentHandle } from '@jini-ai/core/agent-handles';
import { KitErrorBoundary, TooltipLayer, useT } from '@jini-ai/ui';
import { OMChatPane } from "../../widgets/om-chat/index.js";
import type { StudioApiPort } from "../../shared/api/index.js";

import { useOfficeSaveNotice } from '../../pages/office/index.js';

import type { AddonNavigationTarget, StudioNavigationTarget } from "@open-marketing/contracts";
import { NAV_ICONS, WORKSPACE_CANVAS_HANDLE, SIDEBAR_RAIL_HANDLE, navGroupToggleHandle } from "../../shared/navigation/index.js";
import { BrandMark, type PageSection } from "../../shared/ui/index.js";
import { LoadFailureNotice } from '@jini-ai/ui/panel-kit';
import { alertChatOpener, modelProviderIds, useOperationReview, useRouteMounted, useShell } from "./Shell.hooks.js";
import type { ShellProps, NavLink, NavGroup } from "./Shell.hooks.js";
import { TopBar } from "./TopBar.js";
import { StaleBuildNotice } from "@jini-ai/ui/build-identity";
import { useToggleSlot } from "./TopBar.hooks.js";

import { useChartProviderPreference } from '../../features/chart-providers/index.js';

import { BrowserStopButton } from '../../pages/browser/index.js';
import { OwnerApprovalCard } from '../../features/approve/index.js';

import { MeasureSections, SettingsSections, ActivitySections, WorkspaceLanguage } from '../../pages/sections/index.js';
import {
  PluginsPage, AgentPluginsPage, SkillsPage, InstalledAgentAddons, MessagingSettings, WorkspaceConnectorsPage,
  MarketplacePage, MarketplaceLink, AgentRuntimes, PlannedPage, CalendarPage, AutomationsPage,
  OfficePage, InboxPage, AudiencePage, ReportsPage, ObservabilityPage, TrackingPage,
  LeadsPage, MeasurePage, ResultsOverview, SyncNotices, Playground, BrowserPage,
  AdSpendCapSettings, BudgetAlertSettings, FormsSettings,
  WorkspaceCanvas, AlertsFeed, GenerationLimit, PaidSendingCard, PaidSendingLimit, PauseAllAds, Overview, BrandProfile,
  AgentBehaviorSettings, LocalAccessSettings, DiagnosticExportSettings, DiagnosticServices, UsageSharingSettings, DiagnosticRetentionSettings,
  DatabaseBackupSettings, Events, ChartProviderPicker,
} from './Shell.pages.js';
import { AppearancePicker } from './AppearancePicker.js';

function reloadPage() { window.location.reload(); }

/** Pages that stay open when the workspace could not be loaded: they are where a person looks for the cause. */
const worksWithoutWorkspace: ReadonlySet<StudioNavigationTarget> = new Set<StudioNavigationTarget>(['appearance', 'observability', 'settings']);

/** One operator application: feature rail, central canvas, global docked assistant. */
export function Shell(props: ShellProps) {
  const t = useT();
  const shell = useShell(props);
  const chartPreference = useChartProviderPreference({ storage: props.appearance?.storage ?? null });
  const review = useOperationReview(props);
  useStudioTooltips();
  const toggleSlot = useToggleSlot();
  const [parts] = useState(createPendingParts);
  const officeSaves = useOfficeSaveNotice();
  const { fullPageChat } = shell.chatRoute;
  return <div className="shell" data-shell-region="layout" data-chat-open={shell.chatOpen} data-rail={shell.sidebar.rail}>
    <TooltipLayer />
    <StaleBuildNotice source="/build-identity" />
    <a className="skip-link" href="#workspace-canvas">{t('Skip to workspace canvas')}</a>
    <Sidebar shell={shell} api={props.api} />
    <main id={WORKSPACE_CANVAS_HANDLE} className="workspace-main" data-shell-region="main" inert={review.card !== null} tabIndex={-1} aria-label={t('Workspace canvas')}
      {...agentHandle({ handle: WORKSPACE_CANVAS_HANDLE }, { role: "region", page: shell.target })}>
      <TopBar history={shell.history} connection={shell.connection} settingsActive={shell.target === "settings"} settingsRef={shell.settingsRef} openSettings={shell.openSettings} api={props.api} appearance={shell.appearance} toggleRef={toggleSlot.ref} notice={officeSaves.notice}
        heading={{ label: shell.page.label, description: shell.page.description, ref: shell.headingRef }} />
      <div className="canvas-content" data-shell-region="page">
        {shell.error && shell.snapshot && <p role="alert" className="error-notice">{shell.error}</p>}
        {review.unconfirmedId && <p role="status">{t('We couldn’t confirm the last action. Check its status before trying again.')}</p>}
        <PendingPartsContext.Provider value={parts}><Suspense fallback={<p role="status">{t('Opening your workspace…')}</p>}>
          {shell.error && !shell.snapshot && !worksWithoutWorkspace.has(shell.target) ? <LoadFailureNotice retryLabel={t('Try again')} retryingLabel={t('Trying again…')} message={shell.error} retrying={shell.retrying} onRetry={shell.retry} />
            : <KitErrorBoundary resetKey={shell.target} title={t('Studio could not display this screen. Reload to reopen the workspace.')} retryLabel={t('Try again')} onRetry={reloadPage}>
              <CanvasPage shell={shell} host={props} chartPreference={chartPreference} onSaveFailed={officeSaves.onSaveFailed} />
            </KitErrorBoundary>}
          <RouteMounted target={shell.requestedTarget} navigation={props.navigation} parts={parts} />
        </Suspense></PendingPartsContext.Provider>
      </div>
      {props.connectorSignIn && <aside className="connector-sign-in-notice" role="status">
        <a href={props.connectorSignIn} target="_blank" rel="noreferrer">{t('Sign in to your connector')}</a>
      </aside>}
      <OMChatPane workspace={shell.snapshot?.workspace} fullPage={fullPageChat} inventory={shell.inventory} deferDefault={shell.target === '/ai-agents'} installedAddons={shell.installedAddons} siteProvider={chartPreference.provider}
        focusRequest={shell.chatRoute.focusRequest} sampleSelection={shell.chatRoute.sampleSelection} onSampleSelection={shell.chatRoute.setSampleSelection} toggleSlot={toggleSlot.element} watch={props.watch} storage={props.appearance?.storage} display={props.chatDisplay} session={props.session} api={props.api} runtime={props.runtime} charts={props.charts} addonRevision={props.addonRevision} sample={shell.mode === "sample"} available={shell.chatAvailable} open={fullPageChat || shell.chatOpen} toggle={shell.toggleChat} prefill={shell.prefill} setupRequest={shell.setupRequest} />
    </main>
    <dialog {...review.dialog.props}>
      {review.card && <OwnerApprovalCard key={review.card.cardId} titleId={review.dialog.titleId} card={review.card} api={props.api} runtime={props.runtime} sample={false} />}
      {review.browser && <BrowserStopButton stop={review.stop} disabled={review.stopping} />}
    </dialog>
  </div>;
}
/** Sits beside the page inside its loading boundary: a route counts as open only once an on-demand page is on screen. */
function RouteMounted(required: Parameters<typeof useRouteMounted>[0]) {
  useRouteMounted(required);
  return null;
}
/** The page for the current address. When the workspace could not be loaded, only `worksWithoutWorkspace` pages show. */
function CanvasPage({ shell, host, chartPreference, onSaveFailed }: {
  shell: ReturnType<typeof useShell>; host: ShellProps; chartPreference: ReturnType<typeof useChartProviderPreference>;
  onSaveFailed: ReturnType<typeof useOfficeSaveNotice>['onSaveFailed'];
}) {
  const t = useT();
  return <>
    {shell.target === "appearance" && <AppearancePicker appearance={shell.appearance} />}
    <DedicatedSettings shell={shell} host={host} />
    {shell.target === "observability" && host.api.observability && <ObservabilityPage api={host.api} runtime={host.runtime} />}
    {shell.target === "browser" && <BrowserPage api={host.api} runtime={host.runtime} handoffOperationId={shell.handoffOperationId} />}
    {shell.target === "playground" && <Playground settings={shell.session.settings} onOpenAssistant={shell.focusAssistant} onPrompt={shell.openPrompt} />}
    {shell.target === "settings" && (shell.settingsReady ? <ShellSettings shell={shell} host={host} chartPreference={chartPreference} />
      : <p role="status">{t('Opening your workspace…')}</p>)}
    {shell.target === "measure" && <MeasureSections overview={<Deferred><ResultsOverview api={host.api} runtime={host.runtime} /></Deferred>} notice={<Deferred><SyncNotices api={host.api} runtime={host.runtime} /></Deferred>} tracking={<Deferred><TrackingPage api={host.api} runtime={host.runtime} /></Deferred>} results={<Deferred><MeasurePage api={host.api} runtime={host.runtime} storage={host.appearance?.storage} />{shell.snapshot && <WorkspaceCanvas target="measure" snapshot={shell.snapshot} cards={shell.session.cards} onOpenChat={shell.openChat} api={host.api} runtime={host.runtime} />}</Deferred>} />}
    {shell.target === "activity" && <ActivitySections leads={<Deferred><LeadsPage api={host.api} runtime={host.runtime} /></Deferred>} alerts={shell.snapshot && <Deferred><AlertsFeed api={host.api} runtime={host.runtime}
      openChat={alertChatOpener({ session: host.session, focus: shell.focusAssistant })} /></Deferred>} activity={shell.snapshot && <Deferred><WorkspaceCanvas target="activity" snapshot={shell.snapshot} cards={shell.session.cards} onOpenChat={shell.openChat} api={host.api} runtime={host.runtime} /></Deferred>} />}
    {shell.marketplaceTarget && <MarketplacePage target={shell.marketplaceTarget} />}
    {shell.target === "/inbox" && <InboxPage openPrompt={shell.openPrompt} />}
    {shell.plannedTarget && <PlannedPage target={shell.plannedTarget} />}
    {shell.target === "/audience" && <AudiencePage api={host.api} runtime={host.runtime} />}
    {shell.target === "/reports" && <ReportsPage api={host.api} runtime={host.runtime} charts={host.charts} siteProvider={chartPreference.provider} />}
    {shell.target === "/calendar" && <CalendarPage api={host.api} runtime={host.runtime} session={host.session} host={host.calendar} revision={host.addonRevision ?? host.reconnectVersion} />}
    {shell.target === "/automations" && <AutomationsPage api={host.api} runtime={host.runtime} session={host.session} host={host.scheduler} revision={host.addonRevision ?? host.reconnectVersion} />}
    {(shell.target === "/docs" || shell.target === "/spreadsheets") && <OfficePage piece={shell.target === "/docs" ? "docs" : "spreadsheet"} chartHost={host.charts?.host} siteProvider={chartPreference.provider} onAsk={shell.openPrompt} api={host.api} runtime={host.runtime} session={host.session} host={host.office} onSaveFailed={onSaveFailed} revision={host.addonRevision ?? host.reconnectVersion} />}
    {shell.target === "/pdf" && <OfficePage piece="pdf" api={host.api} runtime={host.runtime} session={host.session} host={host.office} onSaveFailed={onSaveFailed} revision={host.addonRevision ?? host.reconnectVersion} />}
    {shell.target === "/notes" && <OfficePage piece="notes" api={host.api} runtime={host.runtime} session={host.session} host={host.office} onSaveFailed={onSaveFailed} revision={host.addonRevision ?? host.reconnectVersion} />}
    {shell.target === "/slides" && <OfficePage api={host.api} runtime={host.runtime} session={host.session} host={host.office} onSaveFailed={onSaveFailed} revision={host.addonRevision ?? host.reconnectVersion} />}
    <WorkspaceRoute shell={shell} host={host} />
  </>;
}
function DedicatedSettings({ shell, host }: { shell: ReturnType<typeof useShell>; host: ShellProps }) {
  const t = useT();
  const props = { api: host.api, runtime: host.runtime };
  const sample = shell.mode === 'sample';
  switch (shell.target) {
    case '/settings/brand': return <BrandProfile {...props} watch={host.watch} sample={sample} onOpenChat={shell.openChat} />;
    case '/settings/forms': return sample ? <p>{t('Connect to your workspace server to edit your lead forms.')}</p> : <FormsSettings {...props} />;
    case '/settings/messaging': return sample ? <p>{t('Connect to your workspace server to manage your senders.')}</p> : <MessagingSettings {...props} online={host.online} quietReconnectVersion={host.quietReconnectVersion} />;
    default: return null;
  }
}

function storageSettings({ host, connected, t }: { host: ShellProps; connected: boolean; t: ReturnType<typeof useT> }) {
  const { api, runtime } = host;
  if (!connected) return [];
  const contributions = [];
  if (api.databaseBackup) contributions.push({
    id: 'database-backup', label: t('Database backups'),
    content: <DatabaseBackupSettings api={api.databaseBackup} runtime={runtime} />,
  });
  if (api.diagnosticExport) contributions.push({
    id: 'diagnostic-export', label: t('Diagnostic export'),
    content: <><DiagnosticExportSettings api={api.diagnosticExport} runtime={runtime} />{api.addons && <DiagnosticServices api={api} runtime={runtime} />}</>,
  });
  if (api.diagnosticRetention) contributions.push({
    id: 'diagnostic-retention', label: t('Local cleanup'),
    content: <DiagnosticRetentionSettings api={api.diagnosticRetention} runtime={runtime} />,
  });
  return contributions;
}

function deferSection({ content, ...section }: PageSection): PageSection {
  return { ...section, content: <Deferred>{content}</Deferred> };
}

/** A part of a page whose code is still on its way. Every tab panel stays mounted, so each waits on its own. */
function Deferred({ children }: { children: ReactNode }) {
  return <Suspense fallback={<PartLoading />}>{children}</Suspense>;
}

function PartLoading() {
  const t = useT();
  usePendingPart();
  return <p role="status">{t('Loading…')}</p>;
}

function ShellSettings({ shell, host, chartPreference }: {
  shell: ReturnType<typeof useShell>; host: ShellProps; chartPreference: ReturnType<typeof useChartProviderPreference>;
}) {
  const t = useT();
  const limits = shell.mode === 'connected' && host.api.tool;
  const allowance = shell.snapshot && <>
    <WorkspaceCanvas target="settings" snapshot={shell.snapshot} cards={shell.session.cards} onOpenChat={shell.openChat} api={host.api} runtime={host.runtime}
      allowanceAction={limits ? <GenerationLimit api={host.api} runtime={host.runtime} onSaved={shell.refreshSnapshot} /> : undefined}
      paidSendingAction={limits ? <PaidSendingLimit api={host.api} runtime={host.runtime} onSaved={shell.refreshSnapshot} /> : undefined}
      paidSendingCard={limits ? <PaidSendingCard api={host.api} runtime={host.runtime} onSaved={shell.refreshSnapshot} /> : undefined} />
    {limits && <AdSpendCapSettings api={host.api} runtime={host.runtime} />}
  </>;
  const contributions: PageSection[] = [{
    id: 'local-access', label: t('Local access'), content: <LocalAccessSettings api={host.api} runtime={host.runtime} />,
  }];
  contributions.push(...storageSettings({ host, connected: shell.mode === 'connected', t }));
  if (host.api.audienceEmails) contributions.push({
    id: 'agent-behavior', label: t('Agent behavior'), content: <AgentBehaviorSettings session={host.session} projections={host.api.projections} />,
  });
  if (host.api.usageSharing) contributions.push({
    id: 'usage-sharing', label: t('Usage data'), content: <UsageSharingSettings api={host.api} runtime={host.runtime} />,
  });
  if (host.charts) contributions.push({
    id: 'chart-renderer', label: t('Chart renderer'), content: <ChartProviderPicker charts={host.charts} preference={chartPreference} />,
  });
  if (host.api.budgetAlerts) contributions.push({
    id: 'budget-alerts', label: t('Budget alerts'), content: <BudgetAlertSettings api={host.api} runtime={host.runtime} />,
  });
  if (shell.allowanceTab) contributions.push({ id: 'allowance', label: t('Allowance'), content: allowance });
  return <SettingsSections language={<WorkspaceLanguage {...host.language} />} contributions={contributions.map(deferSection)}
    developer={<Deferred><Events api={host.api} runtime={host.runtime} server={shell.server} /></Deferred>} />;
}

function WorkspaceRoute({ shell, host }: { shell: ReturnType<typeof useShell>; host: ShellProps }) {
  if (shell.connectorTarget) return <WorkspaceConnectorsPage ports={host.connectorPorts} host={host} />;
  return <WorkspacePage shell={shell} host={host} />;
}

function WorkspacePage({ shell, host }: { shell: ReturnType<typeof useShell>; host: ShellProps }) {
  const t = useT();
  if (shell.target === '/ai-agents') return <AiAgents shell={shell} host={host} />;
  if (shell.addonTarget) return <AddonPage modelProviderIds={modelProviderIds(shell.session)} onOpenChat={shell.openChat} target={shell.addonTarget} api={host.api} runtime={host.runtime} online={host.online} quietReconnectVersion={host.quietReconnectVersion} reconnectVersion={host.addonRevision ?? host.reconnectVersion} />;
  if (!shell.canvasTarget || ['measure', 'settings', 'activity'].includes(shell.canvasTarget)) return null;
  if (!shell.snapshot) return <p role="status">{t('Opening your workspace…')}</p>;
  if (shell.canvasTarget === 'workspaces') return <Overview snapshot={shell.snapshot} api={host.api} runtime={host.runtime} storage={host.appearance?.storage}
    settings={shell.session.settings} onPrompt={shell.openPrompt} />;
  const limits = shell.mode === 'connected' && host.api.tool;
  /* The daily generation limit is changed in Settings > Allowance; beside this button it read as an ad limit. */
  const controls = shell.canvasTarget === 'campaigns' && limits ? {
    haltAction: <PauseAllAds api={host.api} runtime={host.runtime} onHalted={shell.refreshSnapshot} />,
  } : {};
  return <WorkspaceCanvas target={shell.canvasTarget} watch={host.watch} snapshot={shell.snapshot} cards={shell.session.cards} onOpenChat={shell.openChat} api={host.api} runtime={host.runtime} {...controls} />;
}
function AiAgents({ shell, host }: { shell: ReturnType<typeof useShell>; host: ShellProps }) {
  const t = useT();
  if (!shell.snapshot) return <p role="status">{t('Opening your workspace…')}</p>;
  return <AgentRuntimes session={host.session} state={shell.session} inventory={shell.inventory} available={shell.chatAvailable}
    sample={shell.mode === 'sample'} sampleSelection={shell.chatRoute.sampleSelection} openChat={shell.chatRoute.openChat} isCurrent={shell.chatRoute.isCurrent}
    keys={{ api: host.api, runtime: host.runtime }}
    addons={<InstalledAgentAddons api={host.api} runtime={host.runtime} catalog={shell.installedAddons} revision={host.addonRevision ?? host.reconnectVersion} />} />;
}
/** Local shell chrome follows Tovu's grouped sidebar without taking over OM routing. */
function Sidebar(props: { shell: ReturnType<typeof useShell>; api: StudioApiPort }) {
  const t = useT();
  return <nav id="studio-sidebar" className="sidebar" data-shell-region="nav" aria-label={t('Features')} data-connection-state={props.shell.connection.state}><div className="sidebar-inner">
    <a className="brand" href="#workspaces" aria-label={t('{brand} dashboard', { brand: 'Open Marketing' })}><span className="brand-mark" aria-hidden="true"><BrandMark /></span><span className="brand-label">Open Marketing</span></a>
    <div className="nav-groups"><ul className="nav-links nav-top" data-dashboard-navigation>{props.shell.sidebar.primary.map(renderPrimaryLink)}</ul>{props.shell.sidebar.groups.map(renderNavGroup)}</div>
    <div className="sidebar-footer">
      <button className="rail-toggle" type="button" onClick={props.shell.sidebar.toggleRail} aria-controls="studio-sidebar" aria-expanded={!props.shell.sidebar.rail} aria-label={props.shell.sidebar.toggleLabel} title={props.shell.sidebar.toggleLabel} {...agentHandle({ handle: SIDEBAR_RAIL_HANDLE }, { label: props.shell.sidebar.toggleLabel, role: "button" })}><NavIcon markup={NAV_ICONS.rail} /></button>
    </div>
  </div></nav>;
}
function renderPrimaryLink(link: NavLink) { return <li key={link.target}>{renderNavLink(link)}</li>; }
function renderNavGroup(group: NavGroup) {
  return <section className="nav-group" key={group.id} aria-label={group.label}>
    <button className="group-toggle" type="button" onClick={group.toggle} aria-expanded={group.open} aria-controls={group.id} {...agentHandle({ handle: navGroupToggleHandle({ id: group.id }) }, { role: "button" })}><span>{group.label}</span><NavIcon markup={NAV_ICONS.chevron} /></button>
    <div id={group.id} className="nav-links" hidden={!group.open}>{group.links.map(renderNavLink)}</div>
  </section>;
}
/** The tooltip labels collapsed sidebar icons only; React drops data-tooltip when the sidebar expands. */
function renderNavLink(link: NavLink) {
  return <a key={link.target} className="nav-link" href={"#" + link.target} aria-label={link.label} data-tooltip={link.title} aria-current={link.active ? "page" : undefined} data-soon={link.soon ? "true" : undefined} onClick={link.onClick} data-action="navigate" data-target={link.target}>
    <NavIcon markup={link.icon} /><span className="nav-label">{link.label}</span>{link.soon && <span className="nav-soon" aria-hidden="true">{link.soon}</span>}
  </a>;
}
/** Markup comes exclusively from the checked-in Lucide constants, never external input. */
function NavIcon(props: { markup: string }) {
  return <svg className="nav-icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" dangerouslySetInnerHTML={{ __html: props.markup }} />;
}
/** App composition mounts pages through their public entry; widgets never import upward. */
function AddonPage({ target, ...props }: Pick<ShellProps, 'api' | 'runtime' | 'online' | 'quietReconnectVersion' | 'reconnectVersion'> & { readonly target: AddonNavigationTarget; readonly onOpenChat: () => void; readonly modelProviderIds?: readonly string[] }) {
  switch (target) {
    case '/addons/plugins': return <><MarketplaceLink tab="plugins" /><PluginsPage {...props} /></>;
    case '/addons/agent-plugins':
    case '/addons/integrations': return <><MarketplaceLink tab="agent-plugins" /><AgentPluginsPage {...props} /></>;
    case '/addons/skills': return <SkillsPage {...props} />;
    default: { const exhaustive: never = target; throw new Error('Unsupported add-ons page: ' + exhaustive); }
  }
}
