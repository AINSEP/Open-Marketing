import { useIntegrations, useMailProvider, useOAuthVendor } from '../model/integrations.hooks.js';
import { AddonApproval, AdvancedIntegrations, PluginConnectionDetails } from './IntegrationsPage.js';
import { bundledSkillPaths, type PackageFileNode } from '../model/package-tree.rules.js';
import { Badge, Select } from '@jini-ai/ui-kit/react';
import { CodeWrapToggle, RemixIcon, useT } from '@jini-ai/ui';
import { PageTabs, PageTabIcon, PluginLogo } from '../../../shared/ui/index.js';
import { LoadFailureNotice } from '@jini-ai/ui/panel-kit';
import { useHashSelection } from '../../../shared/ui/hash-selection.hooks.js';
import { PreviewModalShell } from '@jini-ai/ui/preview-modal-shell';
/** Three named routes share the owner package list and upload controls. */
import { createPortal } from 'react-dom';
import { usePackages, usePackageRow, usePackageModal, usePackageInspection, useShowNamedRow } from '../model/packages.hooks.js';
import type { InstalledAddons } from '../../../shared/api/installed-addons.hooks.js';
import { addonDescriptionKey, addonName } from '../model/presentation.rules.js';
import type { PackagePageProps, PackageRowProps } from '../model/packages.hooks.js';
import { PluginSkills } from './PluginSkills.js';
import { usePluginSkills } from '../model/plugin-skills.hooks.js';

/** Plugins, agent plugins and skills use the same install flow. */
export function PackagePage(props: PackagePageProps) {
  const t = useT();
  const page = usePackages(props);
  return <section className="settings-card" data-shell-surface="card" data-page="addons-packages" aria-label={t('Installed add-ons')}>
    {page.busy && <p role="status">{t('Updating add-ons…')}</p>}
    <PackageErrors message={page.error || props.integrations?.error || props.otherError} onRetry={page.refresh} />
    {page.notice && <p role="status">{page.notice}</p>}
    <PageTabs key={props.kind} page={packageRoutes[props.kind]} tabs={[
      { id: 'installed', label: t('Installed'), icon: <PageTabIcon path="m12 3 9 5-9 5-9-5z M3 12l9 5 9-5 M3 16l9 5 9-5" />, content: <InstalledPackages page={page} kind={props.kind} integrations={props.integrations} onOpenChat={props.onOpenChat} hasOtherSkills={props.hasOtherSkills} modelProviderIds={props.modelProviderIds} /> },
      ...(props.integrations && props.mail ? [{ id: 'advanced', label: t('Advanced'), icon: <RemixIcon name="settings-3-line" />, content: <AdvancedIntegrations {...props} page={props.integrations} mail={props.mail} /> }] : []),
      { id: 'add', label: t('Add'), icon: <PageTabIcon path="M12 3v12 M7 8l5-5 5 5 M4 15v6h16v-6" />, content: <AddPackage page={page} kind={props.kind} /> },
    ]} />
    <AddonApproval operation={page.operation} />
    {props.integrations && <AddonApproval operation={props.integrations.operation} />}
    {page.inspection.addon && <PackageFiles inspection={page.inspection} />}
  </section>;
}
/** One message at a time: the list's own failure covers a connections failure from the same moment. */
function PackageErrors({ message, onRetry }: { message?: string; onRetry: () => void }) {
  const t = useT();
  return message ? <LoadFailureNotice retryLabel={t('Try again')} retryingLabel={t('Trying again…')} message={t(message)} onRetry={onRetry} /> : null;
}

const packageRoutes = { plugin: '/addons/plugins', 'agent-plugin': '/addons/agent-plugins', skill: '/addons/skills' };
type PackagePanelProps = { page: ReturnType<typeof usePackages>; kind: PackagePageProps['kind']; integrations?: PackagePageProps['integrations']; onOpenChat?: () => void; hasOtherSkills?: boolean; modelProviderIds?: readonly string[] };

/** Search stays beside the installed list when there are packages to browse. */
function InstalledPackages({ page, kind, integrations, onOpenChat, hasOtherSkills, modelProviderIds }: PackagePanelProps) {
  const t = useT();
  return <section className="package-panel" aria-label={t('Installed add-ons list')}>
    {page.accountSetup && <div className="section-heading"><h2>{t(page.accountSetup.label)}</h2><a href="#/addons/agent-plugins?tab=installed">{t('Show all add-ons')}</a></div>}
    {(kind !== 'skill' || page.items.length > 0) && <PackageToolbar page={page} kind={kind} onOpenChat={onOpenChat} />}
    {kind === 'plugin' && <p className="muted">{t('Charts are available only while their provider plugin is enabled.')}</p>}
    {page.accountSetup && !page.accountItems.length && !page.loading && !page.cursor && <p>{t('No accounts of this type are available.')}</p>}
    {!page.accountSetup && !hasOtherSkills && !page.items.length && !page.loading && !page.error && <div className="package-empty">{kind === 'skill' ? <><h2>{t('No skills installed')}</h2><p>{t('Add a skill to give the assistant reusable instructions. Enable it, then select it from the chat composer when you need it.')}</p><button type="button" onClick={page.addSkill} data-agent-element="skills-empty-add">{t('Add a skill')}</button></> : <p>{t('Installed add-ons will appear here. Upload a ZIP or folder to add one.')}</p>}</div>}
    {page.accountItems.length > 0 && !page.rows.length && <p>{t('No matching add-ons. Try another search.')}</p>}
    <ul className="package-list">{renderPackageRows({ rows: page.rows, modelProviderIds })}</ul>
    {integrations?.cursor && <button type="button" onClick={integrations.next} disabled={integrations.busy} data-agent-element="addons-next-connections" data-action="integrations_list">{t('Next connections page')}</button>}
    {page.cursor && <button type="button" onClick={page.next} disabled={page.busy} data-action="addons_list">{t('Next page')}</button>}
  </section>;
}
function PackageToolbar({ page, kind, onOpenChat }: Pick<PackagePanelProps, 'page' | 'kind' | 'onOpenChat'>) {
  const t = useT();
  return <div className="package-toolbar">
    <label>{t('Search add-ons')}<input type="search" value={page.search} onChange={page.changeSearch} placeholder={t('Search by name, description, or package ID')} data-agent-element="addons-search" /></label>
    {page.typeFilterable && <Select className="jini-input" label={t('Kind')} agentHandle="addons-type" value={page.accountType} onValueChange={page.changeAccountType} options={[{ value: '', label: t('All types') }, { value: 'ad', label: t('Ad accounts') }, { value: 'social', label: t('Social accounts') }, { value: 'other', label: t('Other') }]} />}
    {kind === 'agent-plugin' && <button type="button" onClick={onOpenChat} disabled={!onOpenChat} data-agent-element="integrations-ask-connect">{t('Ask the assistant to connect')}</button>}
  </div>;
}
/** Stage ZIPs and folders for review before the existing installation request. */
function AddPackage({ page, kind }: PackagePanelProps) {
  const t = useT();
  return <section className="package-panel package-dropzone" aria-label={t('Add an add-on')} onDragEnter={page.drop.onZoneDragEnter} onDragOver={page.drop.onZoneDragOver} onDragLeave={page.drop.onZoneDragLeave} onDrop={page.drop.onZoneDrop} data-drag-over={page.drop.dragOver} data-agent-element="addons-dropzone">
    <p>{t('Drop a ZIP or folder here, or choose files below. Review the package before installing.')}</p>
    <div className="package-toolbar"><label>{t('Upload ZIP')}<input type="file" accept=".zip" disabled={page.busy} onChange={page.upload} data-agent-element="addons-upload-zip" data-action="addons_install" data-addon-kind={kind} /></label><label>{t('Upload folder')}<input type="file" multiple {...page.folderAttributes} disabled={page.busy} onChange={page.upload} data-agent-element="addons-upload-folder" data-action="addons_install" data-addon-kind={kind} /></label></div>
    {page.drop.dropReadError && <p role="alert">{page.drop.dropReadError}</p>}
    {page.staged.length > 0 && <p role="status" data-agent-element="addons-staged-package">{page.stagedLabel}</p>}
    <div className="package-toolbar"><button type="button" onClick={page.install} disabled={page.busy || !page.staged.length} data-agent-element="addons-install" data-action="addons_install">{t('Install')}</button>{page.staged.length > 0 && <button type="button" onClick={page.clearStage} disabled={page.busy} data-agent-element="addons-clear-stage">{t('Clear selection')}</button>}</div>
    <p className="muted">{t('Upload your own add-on. New installations start enabled.')}</p>
  </section>;
}
function renderPackageRows({ rows, modelProviderIds }: { rows: readonly PackageRowProps[]; modelProviderIds?: readonly string[] }) {
  const shown = [];
  for (const row of rows) shown.push(renderPackageRow({ row, modelProviderIds }));
  return shown;
}
function renderPackageRow({ row, modelProviderIds }: { row: PackageRowProps; modelProviderIds?: readonly string[] }) {
  if (!row.connection) return <PackageRow key={row.addon.id} {...row} />;
  // The server says which packages bring a model, switched on or not; the id list covers an older server.
  const keyOnAiAgents = row.addon.provides?.includes('model') || modelProviderIds?.includes(row.addon.id);
  return <ConnectedPackageRow key={row.addon.id} {...row} connection={row.connection} keyOnAiAgents={keyOnAiAgents} />;
}
/** Skills-only plugins declare no credential cards, so they show no connection controls. */
function ConnectedPackageRow(props: PackageRowProps & { connection: NonNullable<PackageRowProps['connection']>; keyOnAiAgents?: boolean }) {
  const t = useT();
  const setup = useHashSelection({ page: '/addons/agent-plugins', key: 'setup' });
  const plugin = useOAuthVendor({ ...props.connection, hasCredentialCards: props.addon.hasCredentialCards, openSetup: setup === props.addon.id });
  if (!plugin.offersConnection) return <PackageRow {...props} />;
  // A model provider's key is entered on AI Agents > API, so its row only shows and removes what is saved.
  if (props.keyOnAiAgents) return <PackageRow {...props}
    connectionLogo={<PluginLogo name={props.addon.name} asset={plugin.logo} />}
    connectionBadge={<span className="integration-status">{plugin.connectionStatus}</span>}
    connectionButton={props.addon.enabled ? <a href={'#/ai-agents?tab=models&provider=' + encodeURIComponent(props.addon.id)}>{t('API key')}</a> : undefined}
    connectionDetails={<PluginConnectionDetails plugin={plugin} rows={props.connectionRows ?? []} keysElsewhere />} />;
  return <PackageRow {...props} connectionExpanded={plugin.expanded}
    connectionLogo={<PluginLogo name={props.addon.name} asset={plugin.logo} />}
    connectionBadge={<span className="integration-status">{plugin.connectionStatus}</span>}
    connectionButton={<button type="button" onClick={plugin.connect} aria-label={t('Connect {name}', { name: props.addon.name })} aria-expanded={plugin.expanded} data-agent-element="integration-connect" data-addon-id={props.addon.id}>{t('Connect')}</button>}
    connectionDetails={<PluginConnectionDetails plugin={plugin} rows={props.connectionRows ?? []} />} />;
}
type InstalledRowProps = PackageRowProps & { manageHref?: string };
function PackageRow(props: InstalledRowProps) {
  const t = useT();
  const row = usePackageRow(props);
  const setup = useHashSelection({ page: '/addons/agent-plugins', key: 'setup' });
  const rowRef = useShowNamedRow({ named: setup === props.addon.id });
  const expanded = row.expanded || props.connectionExpanded;
  const lead = addonDescriptionKey({ description: props.addon.description });
  const description = t(lead.key, lead.values);
  return <li ref={rowRef} className="package-row" data-enabled={props.addon.enabled && !props.addon.catalogFailed} aria-label={props.addon.name} data-agent-selection={expanded ? 'addon' : 'row'} data-agent-selection-id={props.addon.id}>
    <PackageGlyph addon={props.addon} connectionLogo={props.connectionLogo} />
    <PackageDetail addon={props.addon} connectionBadge={props.connectionBadge} description={description} expanded={row.expanded} expand={row.expand} />
    {props.connectionButton && <div className="package-connect">{props.connectionButton}</div>}
    <PackageActions props={props} row={row} />
    {props.addon.catalogFailed && <PackageCatalogFailure {...props} />}
    <PackageDetails props={props} row={row} description={description} />
  </li>;
}
const catalogFailureText = {
  package: 'Add-on files could not be read.',
  tools: 'Add-on tools could not load.',
  connection: 'The add-on did not answer.',
} as const;
function PackageCatalogFailure({ addon, retryCatalog }: Pick<PackageRowProps, 'addon' | 'retryCatalog'>) {
  const t = useT();
  return <div className="package-expanded">{retryCatalog ? <LoadFailureNotice retryLabel={t('Try again')} retryingLabel={t('Trying again…')} message={t(catalogFailureText[addon.catalogFailure ?? 'tools'])} onRetry={retryCatalog} /> : <p role="alert" className="error-notice">{t(catalogFailureText[addon.catalogFailure ?? 'tools'])}</p>}</div>;
}

type PackageRowView = { props: InstalledRowProps; row: ReturnType<typeof usePackageRow> };
function packageStatus({ addon }: Pick<PackageRowProps, 'addon'>) {
  if (addon.catalogFailed) return { label: 'Failed', tone: 'package-failed' };
  return { label: addon.enabled ? 'Enabled' : 'Disabled', tone: '' };
}
function PackageActions({ props, row }: PackageRowView) {
  const t = useT();
  const status = packageStatus({ addon: props.addon });
  return <div className="package-actions">
    {props.manageHref ? <Badge className={'row-status ' + status.tone}>{t(status.label)}</Badge> : <span className={'package-status ' + status.tone} data-enabled={props.addon.enabled && !props.addon.catalogFailed}>{t(status.label)}</span>}
    {props.manageHref && <a href={props.manageHref}>{t('Manage')}</a>}
    {props.setEnabled && <button type="button" role="switch" className="package-switch" aria-checked={props.addon.enabled} aria-busy={props.busy} aria-label={t('Enable {name}', { name: props.addon.name })} onClick={row.toggle} disabled={props.busy} data-action="addons_set_enabled" data-addon-id={props.addon.id} data-agent-element={'addons-toggle-' + props.addon.id}><span aria-hidden="true" /></button>}
    <button type="button" className="package-icon" aria-label={t('Inspect package files — {name}', { name: props.addon.name })} title={t('Inspect package files — {name}', { name: props.addon.name })} onClick={row.inspect} data-agent-element={'addons-inspect-' + props.addon.id}><RemixIcon name="eye-line" /></button>
    {props.uninstall && !props.addon.builtIn && <button type="button" className="package-icon" aria-label={t('Uninstall {name}', { name: props.addon.name })} title={t('Uninstall {name}', { name: props.addon.name })} onClick={row.remove} disabled={props.busy} data-action="addons_uninstall" data-addon-id={props.addon.id} data-agent-element={'addons-uninstall-' + props.addon.id}><RemixIcon name="delete-bin-line" /></button>}
  </div>;
}
function PackageDetails({ props, row, description }: PackageRowView & { description: string }) {
  const t = useT();
  if (!row.expanded && !props.connectionExpanded) return null;
  return <div className="package-expanded">
    {row.expanded && <><p>{description}</p><dl><div><dt>{t('Package ID')}</dt><dd>{props.addon.id}</dd></div><div><dt>{t('Kind')}</dt><dd>{t(props.addon.kind)}</dd></div><div><dt>{t('Version')}</dt><dd>{props.addon.version}</dd></div><div><dt>{t('Revision')}</dt><dd>{props.addon.revision}</dd></div><div><dt>{t('Status')}</dt><dd>{t(packageStatus({ addon: props.addon }).label)}</dd></div><div><dt>{t('Source')}</dt><dd>{props.addon.builtIn ? t('Built-in') : t('Uploaded')}</dd></div></dl></>}
    {props.connectionDetails}
  </div>;
}
function PackageDetail(props: Pick<PackageRowProps, 'addon' | 'connectionBadge'> & Pick<ReturnType<typeof usePackageRow>, 'expanded' | 'expand'> & { description: string }) {
  return <button type="button" className="package-detail package-expand" onClick={props.expand} aria-expanded={props.expanded} data-agent-element={'addons-details-' + props.addon.id}>
    <span className="package-name">{props.addon.name} {props.connectionBadge}</span>
    <span className="package-description">{props.description}</span>
  </button>;
}
function PackageGlyph({ addon, connectionLogo }: Pick<PackageRowProps, 'addon' | 'connectionLogo'>) {
  if (addon.kind === 'skill') return <span className="package-glyph" aria-hidden="true"><RemixIcon name="book-open-line" /></span>;
  // Plugins without a declared logo use the same monogram tile as connectable ones.
  return <span className="package-logo">{connectionLogo ?? <PluginLogo name={addon.name} />}</span>;
}
export function PluginsPage(props: Omit<PackagePageProps, 'kind'>) { return <PackagePage {...props} kind="plugin" />; }
export function AgentPluginsPage(props: Omit<PackagePageProps, 'kind'>) {
  const integrations = useIntegrations(props);
  const mail = useMailProvider(props);
  return <><PackagePage {...props} kind="agent-plugin" integrations={integrations} mail={mail} />{integrations.notice && <p role="status">{integrations.notice}</p>}</>;
}
export function SkillsPage(props: Omit<PackagePageProps, 'kind'>) {
  const plugin = usePluginSkills(props);
  const tab = useHashSelection({ page: packageRoutes.skill, key: 'tab' });
  const inspection = usePackageInspection({ api: props.api, runtime: props.runtime, revision: props.reconnectVersion });
  return <><PackagePage {...props} kind="skill" hasOtherSkills={plugin.loading || plugin.plugins.length > 0} otherError={plugin.error} retryOther={plugin.refresh} />{tab !== 'add' && <PluginSkills {...plugin} inspect={inspection.open} />}
    {inspection.addon && <PackageFiles inspection={inspection} />}</>;
}

/** The AI Agents page reuses package rows and inspection with management links. */
export function InstalledAgentAddons({ catalog, api, runtime, revision }: Pick<PackagePageProps, 'api' | 'runtime'> & { catalog: InstalledAddons; revision?: number }) {
  const t = useT();
  const inspection = usePackageInspection({ api, runtime, revision });
  const rows = renderInstalledAgentAddons({ catalog, inspect: inspection.open });
  return <section className="settings-card package-panel installed-agent-addons" data-shell-surface="card" aria-label={t('Installed add-ons')}>
    <h2>{t('Installed add-ons')}</h2>
    {catalog.error && <p role="alert" className="error-notice">{t(catalog.error)}</p>}
    {catalog.loading && <p role="status">{t('Updating add-ons…')}</p>}
    <ul className="package-list">{rows}</ul>
    {!rows.length && !catalog.loading && !catalog.error && <p>{t('No agent plugins or skills installed.')}</p>}
    {inspection.addon && <PackageFiles inspection={inspection} showSkills />}
  </section>;
}

function renderInstalledAgentAddons({ catalog, inspect }: { catalog: InstalledAddons; inspect: PackageRowProps['inspect'] }) {
  const rows = [];
  for (const addon of catalog.items) {
    if (addon.kind === 'plugin') continue;
    const manageHref = addon.kind === 'skill' ? '#/addons/skills?tab=installed' : '#/addons/agent-plugins?tab=installed&setup=' + encodeURIComponent(addon.id);
    rows.push(<PackageRow key={addon.kind + ':' + addon.id} addon={{ ...addon, name: addonName(addon) }}
      busy={catalog.loading} retryCatalog={catalog.refresh} inspect={inspect} manageHref={manageHref} />);
  }
  return rows;
}

function renderSkillPaths({ paths }: { paths: readonly string[] }) {
  const rows = [];
  for (const path of paths) rows.push(<li key={path}>{path}</li>);
  return rows;
}

function PackageFiles(props: { inspection: ReturnType<typeof usePackages>['inspection']; showSkills?: boolean }) {
  const t = useT();
  const files = props.inspection;
  const modal = usePackageModal();
  const { addon } = files;
  if (!addon) return null;
  // On the body, so a card with blur or transform cannot trap the fixed dialog inside itself.
  const label = files.skill ? t('Skill files') : t('Package files');
  return createPortal(<div ref={modal.ref} onKeyDown={modal.keyDown} data-agent-selection="dialog" data-agent-selection-id={addon.id}>
    <PreviewModalShell useTHook={useT} className="package-files-modal" title={files.skill?.title ?? t('{name} package files', { name: addon.name })} onClose={files.close} headerExtras={<CodeWrapToggle wrap={files.wrap} onToggle={files.toggleWrap} t={t} agentHandleId="addons-file-wrap" />} views={[{ id: 'files', label, custom:
      <PackageFileBrowser files={files} showSkills={props.showSkills && addon.kind === 'agent-plugin'} /> }]} />
  </div>, document.body);
}

function PackageFileBrowser({ files, showSkills }: { files: ReturnType<typeof usePackageInspection>; showSkills?: boolean }) {
  const t = useT();
  const skills = showSkills ? bundledSkillPaths({ files: files.listing?.files ?? [] }) : [];
  return <div className="package-file-browser">
    <nav aria-label={files.skill ? t('Skill files') : t('Package files')}>{files.listing?.truncated && <p role="note">{t('Some files were omitted because the package reached the inspection limit.')}</p>}
      {files.listing?.secretFile && <p role="alert" className="error-notice">{t('This plugin contains what looks like a secret in {file}. Secrets belong in the Secrets store.', { file: files.listing.secretFile })}</p>}
      {skills.length > 0 && <><h3>{t('Bundled skills')}</h3><ul>{renderSkillPaths({ paths: skills })}</ul></>}
      {packageFileNodes({ nodes: files.tree, files })}
    </nav>
    <PackageFileContent files={files} />
  </div>;
}

function PackageFileContent({ files }: { files: ReturnType<typeof usePackageInspection> }) {
  const t = useT();
  return <section aria-label={t('File content')}>
    <header className="package-file-header"><h3>{files.file?.relativePath ?? t('File content')}</h3></header>
    <div className="package-code-scroll">{files.file ? <>{files.file.content === null ? <p role="status">{t('Content unavailable: {reason}.', { reason: t(files.file.omitted ?? '') })}</p> : <pre data-wrap={files.wrap}>{files.file.content}</pre>}</> : <p role="status">{files.status}</p>}</div>
  </section>;
}

/** Native folder disclosures retain keyboard access and independent file-list scrolling. */
function packageFileNodes({ nodes, files }: { nodes: readonly PackageFileNode[]; files: ReturnType<typeof usePackages>['inspection'] }) {
  const rows = [];
  for (const node of nodes) rows.push(<PackageFileEntry key={node.path} node={node} files={files} />);
  return rows;
}
function PackageFileEntry({ node, files }: { node: PackageFileNode; files: ReturnType<typeof usePackages>['inspection'] }) {
  return node.folder ? <details className="package-folder" open><summary data-agent-element={'addons-folder-' + node.path}><RemixIcon name="folder-line" /> {node.name}</summary><div>{packageFileNodes({ nodes: node.children, files })}</div></details>
    : <button type="button" value={node.path} onClick={files.select} aria-pressed={files.selected === node.path} title={node.path} data-agent-element={'addons-file-' + node.path}><RemixIcon name="file-text-line" /> {node.name}</button>;
}
