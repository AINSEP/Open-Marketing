import { useIntegrations, useMailProvider, useOAuthVendor } from '../model/integrations.hooks.js';
import { AdvancedIntegrations, PluginConnectionDetails } from './IntegrationsPage.js';
import type { PackageFileNode } from '../model/package-tree.rules.js';
import { RemixIcon } from '@jini-ai/ui';
import { PageTabs, PageTabIcon } from '../../../shared/ui/index.js';
import { PreviewModalShell } from '@jini-ai/ui/preview-modal-shell';
/** Three named routes share the owner package list and upload controls. */
import { usePackages, usePackageRow, usePackageModal } from '../model/packages.hooks.js';
import type { PackagePageProps, PackageRowProps } from '../model/packages.hooks.js';

/** Plugins, agent plugins and skills use the same install flow. */
export function PackagePage(props: PackagePageProps) {
  const page = usePackages(props);
  return <section className="settings-card" data-page="addons-packages" aria-label="Installed add-ons">
    {page.busy && <p role="status">Updating add-ons…</p>}
    {page.error && <p role="alert" className="error-notice">{page.error}</p>}
    {page.notice && <p role="status">{page.notice}</p>}
    <PageTabs key={props.kind} page={packageRoutes[props.kind]} tabs={[
      { id: 'installed', label: 'Installed', icon: <PageTabIcon path="m12 3 9 5-9 5-9-5z M3 12l9 5 9-5 M3 16l9 5 9-5" />, content: <InstalledPackages page={page} kind={props.kind} integrations={props.integrations} onOpenChat={props.onOpenChat} /> },
      ...(props.integrations && props.mail && (props.integrations.messaging.length > 0 || props.integrations.conversionPlugins.length > 0 || props.mail.hasSavedSettings || props.mail.settings?.candidates.some(isConnectedMail)) ? [{ id: 'advanced', label: 'Advanced', icon: <RemixIcon name="settings-3-line" />, content: <AdvancedIntegrations {...props} page={props.integrations} mail={props.mail} /> }] : []),
      { id: 'add', label: 'Add', icon: <PageTabIcon path="M12 3v12 M7 8l5-5 5 5 M4 15v6h16v-6" />, content: <AddPackage page={page} kind={props.kind} /> },
    ]} />
    {page.inspection.addon && <PackageFiles inspection={page.inspection} />}
  </section>;
}
const packageRoutes = { plugin: '/addons/plugins', 'agent-plugin': '/addons/agent-plugins', skill: '/addons/skills' };
type PackagePanelProps = { page: ReturnType<typeof usePackages>; kind: PackagePageProps['kind']; integrations?: PackagePageProps['integrations']; onOpenChat?: () => void };

/** Search and refresh stay beside the installed list across all package kinds. */
function InstalledPackages({ page, kind, integrations, onOpenChat }: PackagePanelProps) {
  return <section className="package-panel" aria-label="Installed add-ons list">
    <div className="package-toolbar"><label>Search add-ons<input type="search" value={page.search} onChange={page.changeSearch} placeholder="Search by name, description, or package ID" data-agent-element="addons-search" /></label><button type="button" onClick={page.refresh} disabled={page.busy} data-action="addons_list">Refresh</button>{kind === 'agent-plugin' && <button type="button" onClick={onOpenChat} disabled={!onOpenChat} data-agent-element="integrations-ask-connect">Ask the assistant to connect</button>}</div>
    {kind === 'plugin' && <p className="muted">Charts are available only while their provider plugin is enabled.</p>}
    {!page.items.length && !page.loading && !page.error && <div className="package-empty">{kind === 'skill' ? <><h2>No skills installed</h2><p>Add a skill to give the assistant reusable instructions. Enable it, then select it from the chat composer when you need it.</p><button type="button" onClick={page.addSkill} data-agent-element="skills-empty-add">Add a skill</button></> : <p>Installed add-ons will appear here. Upload a ZIP or folder to add one.</p>}</div>}
    {page.items.length > 0 && !page.rows.length && <p>No matching add-ons. Try another search.</p>}
    <ul className="package-list">{page.rows.map(renderPackageRow)}</ul>
    {integrations?.cursor && <button type="button" onClick={integrations.next} disabled={integrations.busy} data-agent-element="addons-next-connections" data-action="integrations_list">Next connections page</button>}
    {page.cursor && <button type="button" onClick={page.next} disabled={page.busy} data-action="addons_list">Next page</button>}
  </section>;
}
/** Stage ZIPs and folders for review before the existing installation request. */
function AddPackage({ page, kind }: PackagePanelProps) {
  return <section className="package-panel package-dropzone" aria-label="Add an add-on" onDragEnter={page.drop.onZoneDragEnter} onDragOver={page.drop.onZoneDragOver} onDragLeave={page.drop.onZoneDragLeave} onDrop={page.drop.onZoneDrop} data-drag-over={page.drop.dragOver} data-agent-element="addons-dropzone">
    <p>Drop a ZIP or folder here, or choose files below. Review the package before installing.</p>
    <div className="package-toolbar"><label>Upload ZIP<input type="file" accept=".zip" disabled={page.busy} onChange={page.upload} data-agent-element="addons-upload-zip" data-action="addons_install" data-addon-kind={kind} /></label><label>Upload folder<input type="file" multiple {...page.folderAttributes} disabled={page.busy} onChange={page.upload} data-agent-element="addons-upload-folder" data-action="addons_install" data-addon-kind={kind} /></label></div>
    {page.drop.dropReadError && <p role="alert">{page.drop.dropReadError}</p>}
    {page.staged.length > 0 && <p role="status" data-agent-element="addons-staged-package">{page.stagedLabel}</p>}
    <div className="package-toolbar"><button type="button" onClick={page.install} disabled={page.busy || !page.staged.length} data-agent-element="addons-install" data-action="addons_install">Install</button>{page.staged.length > 0 && <button type="button" onClick={page.clearStage} disabled={page.busy} data-agent-element="addons-clear-stage">Clear selection</button>}</div>
    <p className="muted">Upload your own add-on. New installations start disabled.</p>
  </section>;
}
function renderPackageRow(row: PackageRowProps) { return row.connection ? <ConnectedPackageRow key={row.addon.id} {...row} /> : <PackageRow key={row.addon.id} {...row} />; }
/** Skills-only plugins declare no credential cards, so they show no connection controls. */
function ConnectedPackageRow(props: PackageRowProps) {
  const plugin = useOAuthVendor({ ...props.connection!, hasCredentialCards: props.addon.hasCredentialCards });
  if (!plugin.offersConnection) return <PackageRow {...props} />;
  return <PackageRow {...props} connectionExpanded={plugin.expanded}
    connectionActions={<><span className="integration-status">{plugin.connectionStatus}</span><button type="button" onClick={plugin.connect} aria-label={'Connect ' + props.addon.name} aria-expanded={plugin.expanded} data-agent-element="integration-connect" data-addon-id={props.addon.id}>Connect</button></>}
    connectionDetails={<PluginConnectionDetails plugin={plugin} rows={props.connectionRows ?? []} />} />;
}
function isConnectedMail(row: { status: string }) { return row.status === 'connected'; }
function PackageRow(props: PackageRowProps) {
  const row = usePackageRow(props);
  return <li className="package-row" data-enabled={props.addon.enabled} aria-label={props.addon.name}>
    <span className="package-glyph" aria-hidden="true"><RemixIcon name={props.addon.kind === 'skill' ? 'book-open-line' : 'plug-line'} /></span>
    <button type="button" className="package-detail package-expand" onClick={row.expand} aria-expanded={row.expanded} data-agent-element={'addons-details-' + props.addon.id}>
      <span className="package-name">{props.addon.name} <small>{props.addon.version}</small></span>
      <span className="package-description">{props.addon.description}</span>
      {props.addon.kind === 'agent-plugin' && <span className="package-description">{props.addon.admitted === undefined
        ? 'Vendor tool admission unknown' : props.addon.admitted ? 'Vendor tools admitted' : 'Vendor tools unavailable'}</span>}
    </button>
    <div className="package-actions">{props.connectionActions}
      <span className="package-status" data-enabled={props.addon.enabled}>{props.addon.enabled ? 'Enabled' : 'Disabled'}</span>
      <button type="button" role="switch" className="package-switch" aria-checked={props.addon.enabled} aria-busy={props.busy} aria-label={'Enable ' + props.addon.name} onClick={row.toggle} disabled={props.busy} data-action="addons_set_enabled" data-addon-id={props.addon.id} data-agent-element={'addons-toggle-' + props.addon.id}><span aria-hidden="true" /></button>
      <button type="button" className="package-icon" aria-label={'Inspect package files — ' + props.addon.name} title={'Inspect package files — ' + props.addon.name} onClick={row.inspect} data-agent-element={'addons-inspect-' + props.addon.id}><RemixIcon name="eye-line" /></button>
      {!props.addon.builtIn && <button type="button" className="package-icon" aria-label={'Uninstall ' + props.addon.name} title={'Uninstall ' + props.addon.name} onClick={row.remove} disabled={props.busy} data-action="addons_uninstall" data-addon-id={props.addon.id} data-agent-element={'addons-uninstall-' + props.addon.id}><RemixIcon name="delete-bin-line" /></button>}
    </div>
    {(row.expanded || props.connectionExpanded) && <div className="package-expanded">
      {row.expanded && <><p>{props.addon.description}</p><dl><div><dt>Package ID</dt><dd>{props.addon.id}</dd></div><div><dt>Kind</dt><dd>{props.addon.kind}</dd></div><div><dt>Version</dt><dd>{props.addon.version}</dd></div><div><dt>Revision</dt><dd>{props.addon.revision}</dd></div><div><dt>Status</dt><dd>{props.addon.enabled ? 'Enabled' : 'Disabled'}</dd></div><div><dt>Source</dt><dd>{props.addon.builtIn ? 'Built-in' : 'Uploaded'}</dd></div></dl></>}
      {props.connectionDetails}
    </div>}
  </li>;
}
export function PluginsPage(props: Omit<PackagePageProps, 'kind'>) { return <PackagePage {...props} kind="plugin" />; }
export function AgentPluginsPage(props: Omit<PackagePageProps, 'kind'>) {
  const integrations = useIntegrations(props);
  const mail = useMailProvider(props);
  return <><PackagePage {...props} kind="agent-plugin" integrations={integrations} mail={mail} />{integrations.error && <p role="alert">{integrations.error}</p>}{integrations.notice && <p role="status">{integrations.notice}</p>}</>;
}
export function SkillsPage(props: Omit<PackagePageProps, 'kind'>) { return <PackagePage {...props} kind="skill" />; }

/** All three package kinds use Jini's read-only preview chrome with a file/content split. */
function PackageFiles(props: { inspection: ReturnType<typeof usePackages>['inspection'] }) {
  const files = props.inspection;
  const modal = usePackageModal();
  return <div ref={modal.ref} onKeyDown={modal.keyDown}>
    <PreviewModalShell className="package-files-modal" title={files.addon!.name + ' package files'} onClose={files.close} views={[{ id: 'files', label: 'Package files', custom:
      <div className="package-file-browser">
        <nav aria-label="Package files">{files.listing?.truncated && <p role="note">Some files were omitted because the package reached the inspection limit.</p>}
          <p className="muted">Private files are hidden.</p>
          {packageFileNodes({ nodes: files.tree, files })}
        </nav>
        <section aria-label="File content"><header className="package-file-header"><h3>{files.file?.relativePath ?? 'File content'}</h3><button type="button" onClick={files.toggleWrap} aria-pressed={files.wrap} data-agent-element="addons-file-wrap">Wrap: {files.wrap ? 'on' : 'off'}</button></header><div className="package-code-scroll">{files.file ? <>{files.file.content === null ? <p role="status">Content unavailable: {files.file.omitted}.</p> : <pre data-wrap={files.wrap}>{files.file.content}</pre>}</> : <p role="status">{files.status}</p>}</div></section>
      </div> }]} />
  </div>;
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
