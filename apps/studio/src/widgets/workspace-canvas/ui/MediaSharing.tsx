import { createPortal } from 'react-dom';
import { useT } from '@jini-ai/ui';
import { MediaLibrary } from './MediaLibrary.js';
import type { MediaLibraryProps } from './MediaLibrary.hooks.js';
import { MediaShareDialog } from './MediaShare.js';
import { useMediaSharing, type ShareTarget } from './MediaSharing.hooks.js';
import './media-sharing.css';

export function MediaSharing(input: MediaLibraryProps) {
    const sharing = useMediaSharing({ enabled: Boolean(input.api.tool) });
    return <div ref={sharing.host}>
        <MediaLibrary {...input} />
        {sharing.actions.map(renderAction.bind(null, sharing.open))}
        {sharing.active && <MediaShareDialog key={sharing.active.id} {...input} item={sharing.active} close={sharing.close} />}
    </div>;
}

function renderAction(open: ReturnType<typeof useMediaSharing>['open'], target: ShareTarget) {
    const key = (target.element.matches('dialog') ? 'preview-' : 'card-') + target.item.id;
    return createPortal(<MediaShareButton press={open.bind(null, target.item)} />, target.element, key);
}

function MediaShareButton({ press }: { press(): void }) {
    const t = useT();
    return <button type="button" className="media-share-trigger" onClick={press}>{t('Share')}</button>;
}
