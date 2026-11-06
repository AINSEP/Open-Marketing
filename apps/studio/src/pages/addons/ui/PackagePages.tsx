import { RemixIcon } from '@jini-ai/ui';
import { PreviewModalShell } from '@jini-ai/ui/preview-modal-shell';
/** Three named routes share the owner package list and upload controls. */
import { usePackages, usePackageRow, usePackageModal } from '../model/packages.hooks.js';
import type { PackagePageProps, PackageRowProps } from '../model/packages.hooks.js';

/** Plugins, agent plugins and skills use the same install flow. */
export function PackagePage(props: PackagePageProps) {
  const page = usePackages(props);
  return <section className="settings-card" data-page="addons-packages" aria-label="Installed add-ons">
    <label>Search add-ons<input type="search" value={page.search} onChange={page.changeSearch} placeholder="Search by name or description" data-agent-element="addons-search" /></label>
    <div className="package-toolbar"><label>Upload ZIP<input type="file" accept=".zip" disabled={page.busy} onChange={page.upload} data-action="addons_install" data-addon-kind={props.kind} /></label><label>Upload folder<input type="file" multiple {...page.folderAttributes} disabled={page.busy} onChange={page.upload} data-action="addons_install" data-addon-kind={props.kind} /></label><button type="button" onClick={page.refresh} disabled={page.busy} data-action="addons_list">Refresh</button></div>
    <p className="muted">Upload your own add-on. New installations start disabled.</p>
    {props.kind === 'plugin' && <p className="muted">Charts are available only while their provider plugin is enabled.</p>}
    {page.busy && <p role="status">Updating add-ons…</p>}
    {page.error && <p role="alert" className="error-notice">{page.error}</p>}
    {page.notice && <p role="status">{page.notice}</p>}
    {!page.items.length && !page.error && <p className="package-empty">Installed add-ons will appear here. Upload a ZIP or folder to add one.</p>}
    {page.items.length > 0 && !page.rows.length && <p>No matching add-ons. Try another search.</p>}
    <ul>{page.rows.map(renderPackageRow)}</ul>
    {page.inspection.addon && <PackageFiles inspection={page.inspection} />}
    {page.cursor && <button type="button" onClick={page.next} disabled={page.busy} data-action="addons_list">Next page</button>}
  </section>;
}
/** Map ABI is a narrow markup wrapper; state/handlers remain in hooks. */
function renderPackageRow(row: PackageRowProps) { return <PackageRow key={row.addon.id} {...row} />; }
function PackageRow(props: PackageRowProps) {
  const row = usePackageRow(props);
  return <li className="package-row" data-enabled={props.addon.enabled} aria-label={props.addon.name}>
    <span className="package-glyph" aria-hidden="true"><RemixIcon name="plug-line" /></span>
    <div className="package-detail"><h2>{props.addon.name} <small>{props.addon.version}</small></h2><p title={props.addon.description}>{props.addon.description}</p></div>
    <div className="package-actions">
      <span className="package-status" data-enabled={props.addon.enabled}>{props.addon.enabled ? 'Enabled' : 'Disabled'}</span>
      <button type="button" role="switch" className="package-switch" aria-checked={props.addon.enabled} aria-busy={props.busy} aria-label={'Enable ' + props.addon.name} title={'Enable or disable — ' + props.addon.name} onClick={row.toggle} disabled={props.busy} data-action="addons_set_enabled" data-addon-id={props.addon.id} data-agent-element={'addons-toggle-' + props.addon.id}><span aria-hidden="true" /></button>
      <button type="button" className="package-icon" aria-label={'Inspect package files — ' + props.addon.name} title={'Inspect package files — ' + props.addon.name} onClick={row.inspect} data-agent-element={'addons-inspect-' + props.addon.id}><RemixIcon name="eye-line" /></button>
      <button type="button" className="package-icon" aria-label={'Uninstall ' + props.addon.name} title={'Uninstall ' + props.addon.name} onClick={row.remove} disabled={props.busy} data-action="addons_uninstall" data-addon-id={props.addon.id} data-agent-element={'addons-uninstall-' + props.addon.id}><RemixIcon name="delete-bin-line" /></button>
    </div>
  </li>;
}
export function PluginsPage(props: Omit<PackagePageProps, 'kind'>) { return <PackagePage {...props} kind="plugin" />; }
export function AgentPluginsPage(props: Omit<PackagePageProps, 'kind'>) { return <PackagePage {...props} kind="agent-plugin" />; }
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
          {files.listing?.files.map(file => <button key={file.relativePath} type="button" value={file.relativePath} onClick={files.select} aria-pressed={files.selected === file.relativePath} title={file.relativePath} data-agent-element={'addons-file-' + file.relativePath}>{file.relativePath}</button>)}
        </nav>
        <section aria-label="File content">{files.file ? <><h3>{files.file.relativePath}</h3>{files.file.content === null ? <p role="status">Content unavailable: {files.file.omitted}.</p> : <pre>{files.file.content}</pre>}</> : <p role="status">{files.status}</p>}</section>
      </div> }]} />
  </div>;
}
