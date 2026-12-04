import { useT } from '@jini-ai/ui';
import { useNativeDialog } from '@jini-ai/ui-kit/react/native';
import { ShareExpiryControls } from '@jini-ai/devops/react/site-share-expiry';
import { useMediaShare, useShareRecord, shareExpiryChoices, type ShareDialogInput, type ShareProvider, type ShareRecord } from './media-share.hooks.js';
import { recordedUrl } from './media-share.hooks.js';
import { ShareConnection } from './ShareConnection.js';

export function MediaShareDialog(input: ShareDialogInput) {
    const t = useT();
    const state = useMediaShare(input);
    const modal = useNativeDialog({ open: true, title: t('Share media'), className: 'media-share-dialog', onClose: input.close });
    const { choices, destination } = state;
    const records = { revoke: state.revoke, busy: state.busy, now: input.runtime.clock.now({}), choices };
    return <dialog {...modal.props}>
        <h2 id={modal.titleId}>{t('Share media')}</h2>
        <p>{input.item.title}</p>
        {state.error && <p role="alert">{t(state.error)}</p>}
        {state.status?.shares.map(renderRecord.bind(null, records))}
        {state.created && !recordedUrl({ status: state.status, url: state.created }) && <a href={state.created} target="_blank" rel="noreferrer">{state.created}</a>}
        {input.item.active && choices.length > 1 && <label>{t('Share via')} <select value={destination?.id} onChange={state.choose} disabled={state.busy}>
            {choices.map(renderProvider)}
        </select></label>}
        {input.item.active && !state.provider && destination && <ShareConnection key={destination.id} {...input} provider={destination} onConnected={state.connectedAccount} />}
        {input.item.active && state.provider && !state.existing && <ShareCreate state={state} />}
        {emptyShare({ active: input.item.active, state }) && <p role="status">{t('Unavailable')}</p>}
        {state.busy && <p role="status">{t('Loading…')}</p>}
        <button type="button" onClick={input.close}>{t('Close')}</button>
    </dialog>;
}

function emptyShare({ active, state }: { active: boolean; state: ReturnType<typeof useMediaShare> }) {
    return !state.busy && state.status && (active ? !state.destination : !state.status.shares.length);
}

function ShareCreate({ state }: { state: ReturnType<typeof useMediaShare> }) {
    const t = useT();
    return <div className="media-share-actions">
        {state.provider?.expiry && <div className="media-share-expiry"><ShareExpiryControls useShareExpiry={state.useExpiry}
            kit={{ Button: NoExpiryAcknowledgement, Select: 'select' }} copy={{ never: t('Never expires'), days: expiryLabel.bind(null, t),
                expired: '', showExpired: '', acknowledge: '' }} status="active" choices={shareExpiryChoices} showExpired={false} /></div>}
        <button type="button" onClick={state.create} disabled={state.busy}>{t('Create share link')}</button>
    </div>;
}
function NoExpiryAcknowledgement() { return null; }
function expiryLabel(t: ReturnType<typeof useT>, days: number) { return t('{count} days', { count: days }); }
function renderProvider(provider: { id: string; label: string }) { return <option key={provider.id} value={provider.id}>{provider.label}</option>; }
type RecordProps = Parameters<typeof MediaShareRecord>[0];
function renderRecord(input: Omit<RecordProps, 'share' | 'label'> & { choices: ShareProvider[] }, share: ShareRecord) {
    const label = input.choices.find(provider => provider.id === share.provider)?.label ?? share.provider;
    return <MediaShareRecord key={share.provider} {...input} share={share} label={label} />;
}

function MediaShareRecord(input: { share: ShareRecord; label: string; busy: boolean; now: number; revoke(input: { provider: string }): Promise<void> }) {
    const t = useT();
    const state = useShareRecord(input);
    const expiry = input.share.expiresAt === undefined ? undefined : new Date(input.share.expiresAt).toLocaleDateString();
    return <section className="media-share-record" aria-label={input.label}>
        <strong>{input.label}</strong>
        {state.expired && <p>{t('Link expired')}</p>}
        {!input.share.url && <p>{t('Share unconfirmed')}</p>}
        {input.share.url && !state.expired && <a href={input.share.url} target="_blank" rel="noreferrer">{input.share.url}</a>}
        {expiry && <p>{t('Expires: {date}', { date: expiry })}</p>}
        <div className="media-share-actions">
            {input.share.url && !state.expired && <button type="button" onClick={state.copy}>{state.copied ? t('Copied') : t('Copy')}</button>}
            <button type="button" onClick={state.stop} disabled={input.busy}>{t('Stop sharing')}</button>
        </div>
        {state.error && <p role="alert">{state.error}</p>}
    </section>;
}
