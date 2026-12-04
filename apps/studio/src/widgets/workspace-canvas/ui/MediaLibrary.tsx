import { Suspense } from 'react';
import { AdminKitProvider } from '@jini-ai/admin/react/kit';
import { RemixIcon, useT } from '@jini-ai/ui';
import { FetchQueryProvider } from '@jini-ai/ui/fetch-query';
import { FindBar } from '@jini-ai/ui/find-bar';
import '@jini-ai/ui/styles/lightbox.css';
import { ApprovalCard } from '../../../features/approve/index.js';
import { PageTabs } from '../../../shared/ui/index.js';
import { attachVideoPoster, useMediaLibrary, type MediaLibraryProps } from './MediaLibrary.hooks.js';
import { MediaProvider, MediaQueryContext, MediaTab, mediaAdminKit, trashPermissions } from './media-admin.hooks.js';
import './media-library.css';

export function MediaLibrary(props: MediaLibraryProps) {
  return <FetchQueryProvider><MediaLibraryContent {...props} /></FetchQueryProvider>;
}

function MediaLibraryContent(props: MediaLibraryProps) {
  const t = useT();
  const { admin, rows, review, findBar, libraryPermissions } = useMediaLibrary(props);
  const search = findBar.find.query;
  return <section ref={review.root} className="media-library" aria-label={t('Media library')} onLoadStartCapture={attachVideoPoster}>
    <div className="media-toolbar">
      <div className="media-search">
        <span className="media-search-icon" aria-hidden="true"><RemixIcon name="search-line" size={16} /></span>
        <FindBar {...findBar} />
      </div>
      <button type="button" onClick={review.refresh} data-agent-element="media-refresh">{t('Refresh')}</button>
    </div>
    {review.error && <p role="alert">{t(review.error)}</p>}
    {review.card && <section className="canvas-card">
      {review.item && <p>{review.item.title}</p>}
      <p>{t('You can restore this item from Trash.')}</p>
      <ApprovalCard key={review.card.cardId} card={review.card} api={props.api} runtime={props.runtime} sample={false}
        humanOnly allowLabel={t('Move to trash')} onDecision={review.decided} />
    </section>}
    <AdminKitProvider kit={mediaAdminKit}>
      <MediaProvider admin={admin}>
        <PageTabs page="media-library" tabs={[
          { id: 'library', label: t('Library'), icon: <RemixIcon name="image-line" />, content:
            <MediaPanel status="active" rows={rows} search={search} permissions={libraryPermissions} /> },
          { id: 'trash', label: t('Trash'), icon: <RemixIcon name="delete-bin-line" />, content:
            <MediaPanel status="trashed" rows={rows} search={search} permissions={trashPermissions} /> },
        ]} />
      </MediaProvider>
    </AdminKitProvider>
  </section>;
}

function MediaPanel({ status, rows, search, permissions }: {
  status: 'active' | 'trashed'; rows: ReturnType<typeof useMediaLibrary>['rows']; search: string; permissions: readonly string[];
}) {
  const t = useT();
  return <MediaQueryContext.Provider value={{ search, status, rows }}>
    <Suspense fallback={<p role="status">{t('Loading media…')}</p>}>
      <MediaTab params={{ filter: 'all' }} permissions={permissions} />
    </Suspense>
  </MediaQueryContext.Provider>;
}
