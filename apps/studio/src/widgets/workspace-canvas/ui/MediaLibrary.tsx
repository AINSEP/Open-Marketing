import type { ReactNode } from 'react';
import { RemixIcon } from '@jini-ai/ui';
import { Lightbox } from '@jini-ai/ui/admin-widgets';
import '@jini-ai/ui/styles/lightbox.css';
import { PageTabs } from '../../../shared/ui/index.js';
import { useMediaLibrary } from './MediaLibrary.hooks.js';
import type { MediaLibraryModel, MediaLibraryProps, MediaRow, useModalDialog } from './MediaLibrary.hooks.js';
import './media-library.css';

/** Browse, view, upload, edit, trash and restore the workspace's images. */
export function MediaLibrary(props: MediaLibraryProps) {
  const page = useMediaLibrary(props);
  return <section className="media-library" aria-label="Media library" onDragEnter={page.drop.onZoneDragEnter} onDragOver={page.drop.onZoneDragOver} onDragLeave={page.drop.onZoneDragLeave} onDrop={page.drop.onZoneDrop} data-drag-over={page.drop.dragOver}>
    <div className="media-toolbar">
      <label className="media-search">Search media<input type="search" value={page.search} onChange={page.changeSearch} placeholder="Search by name or description" data-agent-element="media-search" /></label>
      <button type="button" onClick={page.refresh} disabled={page.busy} data-agent-element="media-refresh">Refresh</button>
      {page.canUpload && <label className="media-upload" data-disabled={page.busy}><RemixIcon name="upload-2-line" size={16} />Upload images<input type="file" multiple accept="image/png,image/jpeg,image/webp" disabled={page.busy} onChange={page.choose} data-agent-element="media-upload" /></label>}
    </div>
    {page.error && !page.editor.item && <p role="alert" className="error-notice">{page.error}</p>}
    {page.drop.dropReadError && <p role="alert" className="error-notice">{page.drop.dropReadError}</p>}
    {page.notice && <p role="status" className="media-notice">{page.notice}</p>}
    <PageTabs page="media-library" tabs={[
      { id: 'library', label: 'Library', icon: <RemixIcon name="image-line" />, content: <MediaGrid page={page} rows={page.rows.active} total={page.totals.active} more={page.more.active} scope="library" /> },
      { id: 'trash', label: 'Trash', icon: <RemixIcon name="delete-bin-line" />, content: <MediaGrid page={page} rows={page.rows.trashed} total={page.totals.trashed} more={page.more.trashed} scope="trash" /> },
    ]} />
    <MediaViewer page={page} />
    <MediaEditor page={page} />
    <MediaPurge page={page} />
  </section>;
}
function MediaGrid({ page, rows, total, more, scope }: { page: MediaLibraryModel; rows: readonly MediaRow[]; total: number; more: (() => void) | null; scope: 'library' | 'trash' }) {
  if (!total) return page.loading ? <p role="status">Loading media…</p> : <div className="media-empty">{scope === 'library' ? <><h2>No images yet</h2><p>Upload an image or drop one here. You can also ask the assistant to create one.</p></> : <p>Trash is empty.</p>}</div>;
  return <>
    {!rows.length && <p>No matching images. Try another search.</p>}
    <ul className="media-grid" data-scope={scope}>{rows.map(renderCard)}</ul>
    {more && <button type="button" onClick={more} disabled={page.busy} data-agent-element={'media-more-' + scope}>Load more</button>}
  </>;
}
function renderCard(row: MediaRow) { return <MediaCard key={row.item.id} row={row} />; }
function MediaCard({ row }: { row: MediaRow }) {
  return <li className="media-card">
    <button type="button" className="media-thumb" onClick={row.open} aria-label={'View ' + row.item.title} data-agent-element={'media-open-' + row.item.id}><img src={row.url} alt={row.item.alt} loading="lazy" /></button>
    <div className="media-card-body">
      <span className="media-title">{row.item.title}</span>
      <small className="muted">{row.facts}</small>
    </div>
    <div className="media-card-actions"><MediaActions row={row} /></div>
  </li>;
}
/** Icon-only controls, so each has a tooltip. Trashed images offer restore and delete. */
function MediaActions({ row }: { row: MediaRow }) {
  const id = row.item.id;
  return row.item.status === 'active' ? <>
    <button type="button" className="media-icon" onClick={row.edit} disabled={row.busy} aria-label={'Edit details of ' + row.item.title} title="Edit details" data-agent-element={'media-edit-' + id}><RemixIcon name="edit-line" size={16} /></button>
    <button type="button" className="media-icon" onClick={row.trash} disabled={row.busy} aria-label={'Move ' + row.item.title + ' to trash'} title="Move to trash" data-agent-element={'media-trash-' + id}><RemixIcon name="delete-bin-line" size={16} /></button>
  </> : <>
    <button type="button" className="media-icon" onClick={row.restore} disabled={row.busy} aria-label={'Restore ' + row.item.title} title="Restore" data-agent-element={'media-restore-' + id}><RemixIcon name="arrow-go-back-line" size={16} /></button>
    <button type="button" className="media-icon" onClick={row.purge} disabled={row.busy} aria-label={'Delete ' + row.item.title + ' forever'} title="Delete forever" data-agent-element={'media-purge-' + id}><RemixIcon name="delete-bin-2-line" size={16} /></button>
  </>;
}
function MediaViewer({ page }: { page: MediaLibraryModel }) {
  const row = page.viewer.row;
  return <Lightbox open={row !== null} title={row?.item.title ?? ''} onClose={page.viewer.close} index={page.viewer.index} count={page.viewer.count} onNavigate={page.viewer.navigate}
    actions={row && <div className="media-viewer-actions"><span>{row.facts}</span><MediaActions row={row} /></div>}>
    {row && <img src={row.url} alt={row.item.alt} />}
  </Lightbox>;
}
function MediaDialog({ title, dialog, children }: { title: string; dialog: ReturnType<typeof useModalDialog>; children: ReactNode }) {
  return <dialog ref={dialog.ref} className="media-dialog" aria-label={title} onCancel={dialog.cancel}>
    <h2>{title}</h2>
    {children}
  </dialog>;
}
function MediaEditor({ page }: { page: MediaLibraryModel }) {
  const { editor } = page;
  return <MediaDialog title="Edit details" dialog={editor.dialog}>
    <form className="media-form" onSubmit={editor.submit}>
      <label>Title<input name="title" required value={editor.details.title} onChange={editor.change} data-agent-element="media-edit-title" /></label>
      <label>Alt text<input name="alt" value={editor.details.alt} onChange={editor.change} data-agent-element="media-edit-alt" /></label>
      <label>Caption<textarea name="caption" rows={3} value={editor.details.caption} onChange={editor.change} data-agent-element="media-edit-caption" /></label>
      <label>Credit<input name="credit" value={editor.details.credit} onChange={editor.change} data-agent-element="media-edit-credit" /></label>
      {editor.item?.filename && <p className="muted">File: {editor.item.filename}</p>}
      {editor.item && page.error && <p role="alert" className="error-notice">{page.error}</p>}
      <div className="media-dialog-actions">
        <button type="button" onClick={editor.close} data-agent-element="media-edit-cancel">Cancel</button>
        <button type="submit" disabled={page.busy} data-agent-element="media-edit-save">Save</button>
      </div>
    </form>
  </MediaDialog>;
}
function MediaPurge({ page }: { page: MediaLibraryModel }) {
  const { purge } = page;
  return <MediaDialog title="Delete forever?" dialog={purge.dialog}>
    <p>{purge.item?.title} will be gone for good. Chats that used it lose the picture.</p>
    <div className="media-dialog-actions">
      <button type="button" onClick={purge.close} data-agent-element="media-purge-cancel">Cancel</button>
      <button type="button" className="danger" onClick={purge.confirm} disabled={page.busy} data-agent-element="media-purge-confirm">Delete forever</button>
    </div>
  </MediaDialog>;
}
