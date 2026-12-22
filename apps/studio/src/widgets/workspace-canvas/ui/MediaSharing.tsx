import { createPortal } from 'react-dom';
import { RemixIcon, useT } from '@jini-ai/ui';
import { Button, IconButton } from '@jini-ai/ui-kit/react';
import { MediaLibrary } from './MediaLibrary.js';
import type { MediaLibraryProps } from './MediaLibrary.hooks.js';
import { MediaShareDialog } from './MediaShare.js';
import { useMediaSharing, type ShareTarget } from './MediaSharing.hooks.js';
import './media-sharing.css';

export function MediaSharing(input: MediaLibraryProps) {
    const sharing = useMediaSharing({ enabled: Boolean(input.api.tool) });
    return <div ref={sharing.host}>
        <MediaLibrary {...input} />
        {sharing.actions.map(renderAction.bind(null, { open: sharing.open }))}
        {sharing.active && <MediaShareDialog key={sharing.active.id} {...input} item={sharing.active} close={sharing.close} />}
    </div>;
}

function renderAction({ open }: Pick<ReturnType<typeof useMediaSharing>, 'open'>, target: ShareTarget) {
    const key = (target.element.matches('dialog') ? 'preview-' : 'card-') + target.item.id;
    const press = open.bind(null, target.item);
    const button = target.element.matches('dialog') ? <MediaShareButton press={press} /> : <MediaShareIcon press={press} />;
    return createPortal(button, target.element, key);
}

function MediaShareButton({ press }: { press(): void }) {
    const t = useT();
    return <Button variant="secondary" className="media-share-trigger" onPress={press}>{t('Share')}</Button>;
}

/** Cards show a bare icon so the title and date keep their room; the label is the accessible name and tooltip. */
function MediaShareIcon({ press }: { press(): void }) {
    const t = useT();
    return <IconButton variant="ghost" className="media-share-trigger om-icon-button" label={t('Share')} onPress={press}>
        <RemixIcon name="share-forward-line" size={16} />
    </IconButton>;
}
