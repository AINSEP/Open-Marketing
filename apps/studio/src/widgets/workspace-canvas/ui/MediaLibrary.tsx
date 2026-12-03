import { useT } from '@jini-ai/ui';
import { agentHandleSegment } from '@jini-ai/core/agent-handles';
import type { ReactNode } from 'react';
import { RemixIcon } from '@jini-ai/ui';
import { Lightbox } from '@jini-ai/ui/admin-widgets';
import '@jini-ai/ui/styles/lightbox.css';
import { ApprovalCard } from '../../../features/approve/index.js';
import { PageTabs } from '../../../shared/ui/index.js';
import { useMediaLibrary, useLocalizedMediaLightbox } from './MediaLibrary.hooks.js';
import type { MediaLibraryModel, MediaLibraryProps, MediaRow, useModalDialog } from './MediaLibrary.hooks.js';
import './media-library.css';

/** Browse, view, upload, edit, trash and restore the workspace's images. */
export function MediaLibrary(props: MediaLibraryProps) {
  const t = useT();
  const page = useMediaLibrary(props);
  return <section className="media-library" aria-label={t("Media library")} onDragEnter={page.drop.onZoneDragEnter} onDragOver={page.drop.onZoneDragOver} onDragLeave={page.drop.onZoneDragLeave} onDrop={page.drop.onZoneDrop} data-drag-over={page.drop.dragOver}>
    <div className="media-toolbar">
      <label className="media-search">{t("Search media")}<input type="search" value={page.search} onChange={page.changeSearch} placeholder={t("Search by name or description")} data-agent-element="media-search" /></label>
      <button type="button" onClick={page.refresh} disabled={page.busy} data-agent-element="media-refresh">{t("Refresh")}</button>
      {page.canUpload && <label className="media-upload" data-disabled={page.busy}><RemixIcon name="upload-2-line" size={16} />{t("Upload images")}<input type="file" multiple accept="image/png,image/jpeg,image/webp" disabled={page.busy} onChange={page.choose} data-agent-element="media-upload" /></label>}
    </div>
    {page.error && !page.editor.item && <p role="alert" className="error-notice">{page.error}</p>}
    {page.drop.dropReadError && <p role="alert" className="error-notice">{t("Could not read one or more dropped files or folders. Make sure they still exist and try again.")}</p>}
    {page.notice && <p role="status" className="media-notice">{page.notice}</p>}
    <PageTabs page="media-library" tabs={[
      { id: 'library', label: t("Library"), icon: <RemixIcon name="image-line" />, content: <MediaGrid page={page} rows={page.rows.active} total={page.totals.active} more={page.more.active} scope="library" /> },
      { id: 'trash', label: t("Trash"), icon: <RemixIcon name="delete-bin-line" />, content: <MediaGrid page={page} rows={page.rows.trashed} total={page.totals.trashed} more={page.more.trashed} scope="trash" /> },
    ]} />
    {page.review.card && <section className="canvas-card">
      {page.review.item && <><img width={96} src={props.api.media.contentUrl({ id: page.review.item.id })} alt={page.review.item.alt} /><p>{page.review.item.title}</p></>}
      <p>{t('You can restore this item from Trash.')}</p>
      <ApprovalCard key={page.review.card.cardId} card={page.review.card} api={props.api} runtime={props.runtime} sample={false}
        humanOnly allowLabel={t('Move to trash')} onDecision={page.review.decided} />
    </section>}
    <MediaViewer page={page} />
    <MediaEditor page={page} />
    <MediaPurge page={page} />
  </section>;
}
function MediaGrid({ page, rows, total, more, scope }: { page: MediaLibraryModel; rows: readonly MediaRow[]; total: number; more: (() => void) | null; scope: 'library' | 'trash' }) {
  const t = useT();
  if (!total) return page.loading ? <p role="status">{t("Loading media…")}</p> : <div className="media-empty">{scope === 'library' ? <><h2>{t("No images yet")}</h2><p>{t("Upload an image or drop one here. You can also ask the assistant to create one.")}</p></> : <p>{t("Trash is empty.")}</p>}</div>;
  return <>
    {!rows.length && <p>{t("No matching images. Try another search.")}</p>}
    <ul className="media-grid" data-scope={scope}>{rows.map(renderCard)}</ul>
    {more && <button type="button" onClick={more} disabled={page.busy} data-agent-element={'media-more-' + scope}>{t("Load more")}</button>}
  </>;
}
function renderCard(row: MediaRow) { return <MediaCard key={row.item.id} row={row} />; }
function MediaCard({ row }: { row: MediaRow }) {
  const t = useT();
  return <li className="media-card" data-agent-selection="row" data-agent-selection-id={row.item.id}>
    <button type="button" className="media-thumb" onClick={row.open} aria-label={t('View {title}', { title: row.item.title })} data-agent-media-preview={row.item.id} data-agent-element={'media-open-' + agentHandleSegment({ value: row.item.id })}><img src={row.url} alt={row.item.alt} loading="lazy" /></button>
    <div className="media-card-body">
      <span className="media-title">{row.item.title}</span>
      <small className="muted">{row.facts}</small>
    </div>
    <div className="media-card-actions"><MediaActions row={row} primary /></div>
  </li>;
}
/** Icon-only controls, so each has a tooltip. Trashed images offer restore and delete. */
function MediaActions({ row, primary }: { row: MediaRow; primary?: boolean }) {
  const t = useT();
  const id = row.item.id;
  return row.item.status === 'active' ? <>
    <button type="button" className="media-icon" onClick={row.edit} disabled={row.busy} aria-label={t('Edit details of {title}', { title: row.item.title })} title={t("Edit details")} data-agent-element={'media-edit-' + id}><RemixIcon name="edit-line" size={16} /></button>
    <button type="button" className="media-icon" onClick={row.trash} disabled={row.trashDisabled} data-watch-submit={primary ? id : undefined} aria-label={t('Move {title} to trash', { title: row.item.title })} title={t("Move to trash")} data-agent-element={'media-trash-' + id}><RemixIcon name="delete-bin-line" size={16} /></button>
  </> : <>
    <button type="button" className="media-icon" onClick={row.restore} disabled={row.busy} aria-label={t('Restore {title}', { title: row.item.title })} title={t("Restore")} data-agent-element={'media-restore-' + id}><RemixIcon name="arrow-go-back-line" size={16} /></button>
    <button type="button" className="media-icon" onClick={row.purge} disabled={row.busy} aria-label={t('Delete {title} forever', { title: row.item.title })} title={t("Delete forever")} data-agent-element={'media-purge-' + id}><RemixIcon name="delete-bin-2-line" size={16} /></button>
  </>;
}
function MediaViewer({ page }: { page: MediaLibraryModel }) {
  const t = useT();
  const row = page.viewer.row;
  return <Lightbox useLightboxHook={useLocalizedMediaLightbox} labels={{ close: t("Close preview"), previous: t("Previous"), next: t("Next") }} open={row !== null} title={row?.item.title ?? ''} onClose={page.viewer.close} index={page.viewer.index} count={page.viewer.count} onNavigate={page.viewer.navigate}
    partAttrs={{ dialog: { 'data-agent-selection': 'lightbox', 'data-agent-selection-id': row?.item.id ?? '' },
      previous: { 'data-agent-element': 'media-preview-previous', 'data-agent-lightbox-step': 'previous' },
      next: { 'data-agent-element': 'media-preview-next', 'data-agent-lightbox-step': 'next' } }}
    actions={row && <div className="media-viewer-actions"><span>{row.facts}</span><MediaActions row={row} /></div>}>
    {row && <img src={row.url} alt={row.item.alt} />}
  </Lightbox>;
}
function MediaDialog({ title, dialog, children, selectionId }: { title: string; dialog: ReturnType<typeof useModalDialog>; children: ReactNode; selectionId?: string }) {
  return <dialog ref={dialog.ref} className="media-dialog" aria-label={title} onCancel={dialog.cancel} data-agent-selection={selectionId ? 'dialog' : undefined} data-agent-selection-id={selectionId}>
    <h2>{title}</h2>
    {children}
  </dialog>;
}
function MediaEditor({ page }: { page: MediaLibraryModel }) {
  const t = useT();
  const { editor } = page;
  return <MediaDialog title={t("Edit details")} dialog={editor.dialog} selectionId={editor.item?.id}>
    <form className="media-form" onSubmit={editor.submit}>
      <label>{t("Title")}<input name="title" required value={editor.details.title} onChange={editor.change} data-agent-element="media-edit-title" /></label>
      <label>{t("Alt text")}<input name="alt" value={editor.details.alt} onChange={editor.change} data-agent-element="media-edit-alt" /></label>
      <label>{t("Caption")}<textarea name="caption" rows={3} value={editor.details.caption} onChange={editor.change} data-agent-element="media-edit-caption" /></label>
      <label>{t("Credit")}<input name="credit" value={editor.details.credit} onChange={editor.change} data-agent-element="media-edit-credit" /></label>
      {editor.item?.filename && <p className="muted">{t('File: {filename}', { filename: editor.item.filename })}</p>}
      {editor.item && page.error && <p role="alert" className="error-notice">{page.error}</p>}
      <div className="media-dialog-actions">
        <button type="button" onClick={editor.close} data-agent-element="media-edit-cancel">{t("Cancel")}</button>
        <button type="submit" disabled={page.busy} data-agent-element="media-edit-save">{t("Save")}</button>
      </div>
    </form>
  </MediaDialog>;
}
function MediaPurge({ page }: { page: MediaLibraryModel }) {
  const t = useT();
  const { purge } = page;
  return <MediaDialog title={t("Delete forever?")} dialog={purge.dialog}>
    <p>{t('{title} will be gone for good. Chats that used it lose the picture.', { title: purge.item?.title ?? "" })}</p>
    <div className="media-dialog-actions">
      <button type="button" onClick={purge.close} data-agent-element="media-purge-cancel">{t("Cancel")}</button>
      <button type="button" className="danger" onClick={purge.confirm} disabled={page.busy} data-agent-element="media-purge-confirm">{t("Delete forever")}</button>
    </div>
  </MediaDialog>;
}
