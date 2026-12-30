import { Suspense, useState } from 'react';
import { AdminKitProvider } from '@jini-ai/admin/react/kit';
import { RemixIcon, useT } from '@jini-ai/ui';
import { FetchQueryProvider } from '@jini-ai/ui/fetch-query';
import { FindBar } from '@jini-ai/ui/find-bar';
import { Button, Checkbox, IconButton } from '@jini-ai/ui-kit/react';
import { ApprovalCard } from '../../../features/approve/index.js';
import { PageTabs } from '../../../shared/ui/index.js';
import { attachVideoPoster, useMediaLibrary, type MediaLibraryProps } from './MediaLibrary.hooks.js';
import { MediaProvider, MediaQueryContext, MediaTab, mediaAdminKit, trashPermissions } from './media-admin.hooks.js';
import { mediaFileAccept, type MediaUploadModel } from './media-upload.hooks.js';
import './media-library.css';
import { matchingChoices } from './media-batch.hooks.js';
import { useMediaSelection } from './canvas-selection.hooks.js';

export function MediaLibrary(props: MediaLibraryProps) {
  return <FetchQueryProvider><MediaLibraryContent {...props} /></FetchQueryProvider>;
}

function MediaLibraryContent(props: MediaLibraryProps) {
  const t = useT();
  const { admin, rows, review, findBar, libraryPermissions, upload, batch } = useMediaLibrary(props);
  useMediaSelection({ root: review.root });
  const search = findBar.find.query;
  const [sortTarget, setSortTarget] = useState<HTMLDivElement | null>(null);
  const refresh = t('Refresh');
  const refreshAttrs = { title: refresh, 'data-agent-element': 'media-refresh' };
  const toolbar = <>
    <div className="media-toolbar">
      <div className="media-search" data-has-query={Boolean(search)}>
        <span className="media-search-icon" aria-hidden="true"><RemixIcon name="search-line" size={16} /></span>
        <FindBar {...findBar} />
      </div>
      <div className="media-sort" ref={setSortTarget}>
        <span className="media-sort-icon" aria-hidden="true"><RemixIcon name="sort-desc" size={16} /></span>
      </div>
      <IconButton variant="secondary" label={refresh} attrs={refreshAttrs} onPress={review.refresh}>
        <RemixIcon name="refresh-line" size={16} />
      </IconButton>
      <MediaBatchButtons batch={batch} />
      {upload.available && <div className="media-upload-control">
        <input ref={upload.inputRef} type="file" hidden multiple accept={mediaFileAccept} aria-label={t('Upload media')}
          data-jini-part="media.upload.file" data-agent-element="media-upload-file" onClick={upload.onInputClick} onChange={upload.onInputChange} />
        <Button variant="primary" pending={upload.busy} onPress={upload.press} attrs={{ 'data-jini-part': 'media.upload.button', 'data-agent-element': 'media-upload-submit' }}>
          <RemixIcon name="upload-2-line" size={16} /> {t('Upload media')}
        </Button>
      </div>}
    </div>
    {upload.available && <UploadFeedback upload={upload} />}
  </>;
  return <section ref={review.root} className="media-library" aria-label={t('Media library')} onLoadStartCapture={attachVideoPoster}>
    {review.error && <p role="alert">{t(review.error)}</p>}
    {batch.notice && <p role="alert">{batch.notice}</p>}
    {review.card && <section className="canvas-card" data-shell-surface="card">
      {review.item && <p>{review.item.title}</p>}
      <p>{t('You can restore this item from Trash.')}</p>
      <ApprovalCard key={review.card.cardId} card={review.card} api={props.api} runtime={props.runtime} sample={false}
        humanOnly allowLabel={t('Move to trash')} onDecision={review.decided} />
    </section>}
    <AdminKitProvider kit={mediaAdminKit}>
      <MediaProvider admin={admin}>
        <PageTabs page="media-library" toolbar={toolbar} tabs={[
          { id: 'library', label: t('Library'), icon: <RemixIcon name="image-line" />, content:
            <><MediaBatchSelection batch={batch} search={search} /><MediaPanel status="active" rows={rows} search={search} permissions={libraryPermissions} sortTarget={sortTarget} upload={upload} /></> },
          { id: 'trash', label: t('Trash'), icon: <RemixIcon name="delete-bin-line" />, content:
            <><p className="media-trash-hint">{t('Restore brings an item back. Empty Trash deletes for good.')}</p>
              <MediaPanel status="trashed" rows={rows} search={search} permissions={trashPermissions} sortTarget={sortTarget} /></> },
        ]} />
      </MediaProvider>
    </AdminKitProvider>
  </section>;
}

/** Both sit in the shared toolbar; media-library.css shows the one that belongs to the open tab. */
function MediaBatchButtons({ batch }: { batch: ReturnType<typeof useMediaLibrary>['batch'] }) {
  const t = useT();
  if (!batch.available) return null;
  const select = t('Select items');
  return <>
    {!batch.selecting && <div className="media-select-control">
      <Button variant="secondary" onPress={batch.toggle}>
        <RemixIcon name="checkbox-multiple-line" size={16} /> <span className="media-select-label">{select}</span>
      </Button>
    </div>}
    <div className="media-empty-control">
      <Button variant="danger" disabled={batch.busy} onPress={batch.empty}>
        <RemixIcon name="delete-bin-line" size={16} /> {t('Empty Trash')}
      </Button>
    </div>
  </>;
}

function MediaBatchSelection({ batch, search }: { batch: ReturnType<typeof useMediaLibrary>['batch']; search: string }) {
  const t = useT();
  if (!batch.available || !batch.selecting) return null;
  return <fieldset className="media-batch-selection">
    <legend>{t('Select items')}</legend>
    {batch.loading && <p role="status">{t('Loading media…')}</p>}
    {batch.error && <p role="alert">{batch.error}</p>}
    <div className="media-batch-actions">
      <Button variant="danger" disabled={!batch.valid || batch.busy} onPress={batch.move}>{t('Move to trash')}</Button>
      <Button variant="secondary" disabled={batch.busy} onPress={batch.toggle}>{t('Cancel')}</Button>
    </div>
    <div className="media-batch-choices">{matchingChoices({ choices: batch.choices, search }).map(renderBatchChoice)}</div>
  </fieldset>;
}

function renderBatchChoice({ id, image, video, ...choice }: ReturnType<typeof useMediaLibrary>['batch']['choices'][number]) {
  return <div key={id} className="media-batch-choice" data-checked={choice.checked} data-disabled={choice.disabled}>
    <span className="media-batch-preview" aria-hidden="true">
      {image && <img src={image} alt="" loading="lazy" />}
      {video && <video src={video} preload="metadata" muted />}
      {!image && !video && <RemixIcon name="file-line" size={32} />}
    </span>
    <Checkbox {...choice} />
  </div>;
}

function UploadFeedback({ upload }: { upload: MediaUploadModel }) {
  const t = useT();
  const cancel = t('Cancel');
  const cancelAttrs = { title: cancel, 'data-jini-part': 'media.upload.clear' };
  return <div className="media-upload-feedback">
    {upload.selected && <div className="media-selection">
      <p role="status">{upload.selected}</p>
      <IconButton variant="ghost" label={cancel} attrs={cancelAttrs} disabled={upload.busy} onPress={upload.clear}>
        <RemixIcon name="close-line" size={16} />
      </IconButton>
    </div>}
    {upload.uploaded && <p role="status">{t('Uploaded')}</p>}
    {upload.error && <p role="alert">{upload.error}</p>}
  </div>;
}

function MediaPanel({ status, rows, search, permissions, sortTarget, upload }: {
  status: 'active' | 'trashed'; rows: ReturnType<typeof useMediaLibrary>['rows']; search: string; permissions: readonly string[];
  sortTarget: HTMLDivElement | null; upload?: MediaUploadModel;
}) {
  const t = useT();
  const drop = upload?.available ? upload : undefined;
  return <MediaQueryContext.Provider value={{ search, status, rows, sortTarget }}>
    <div className="media-drop-area" data-drag-over={drop?.dragOver} onDragEnter={drop?.onZoneDragEnter}
      onDragOver={drop?.onZoneDragOver} onDragLeave={drop?.onZoneDragLeave} onDrop={drop?.onZoneDrop}>
      <Suspense fallback={<p role="status">{t('Loading media…')}</p>}>
        <MediaTab params={{ filter: 'all' }} permissions={permissions} />
      </Suspense>
    </div>
  </MediaQueryContext.Provider>;
}
