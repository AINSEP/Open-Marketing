import { useT, useI18n } from '@jini-ai/ui';
import { formatDate } from '../../../shared/ui/format-date.js';
import { Select } from '@jini-ai/ui-kit/react';
import { useNativeDialog } from '@jini-ai/ui-kit/react/native';
import { ShareExpiryControls } from '@jini-ai/devops/react/site-share-expiry';
import { useMediaShare, useShareRecord, shareExpiryChoices, shareExpiryCopy, type ShareDialogInput, type ShareRecord, recordedUrl } from './media-share.hooks.js';
import { DialogClose } from '../../../shared/ui/index.js';
import { ShareConnection } from './ShareConnection.js';

export function MediaShareDialog(input: ShareDialogInput) {
    const t = useT();
    const state = useMediaShare(input);
    const modal = useNativeDialog({ open: true, title: t('Share media'), className: 'media-share-dialog', onClose: input.close });
    const { choices, destination } = state;
    const records = { revoke: state.revoke, busy: state.busy, now: input.runtime.clock.now({}), labels: state.labels };
    return <dialog {...modal.props}>
        <h2 id={modal.titleId}>{t('Share media')}</h2>
        <div className="media-share-body">
        <p>{input.item.title}</p>
        {state.error && <p role="alert">{t(state.error)}</p>}
        {state.status?.shares.map(renderRecord.bind(null, records))}
        {state.created && !recordedUrl({ status: state.status, url: state.created }) && <a href={state.created} target="_blank" rel="noreferrer">{state.created}</a>}
        {input.item.active && choices.length > 1 && <Select label={t('Share via')} agentHandle={false} value={destination?.id ?? ''}
            onValueChange={state.choose} disabled={state.busy} options={choices.map(providerOption)} />}
        {input.item.active && !state.provider && destination && <ShareConnection key={destination.id} {...input} provider={destination} onConnected={state.connectedAccount} />}
        {input.item.active && state.provider && !state.existing && <ShareCreate state={state} />}
        {emptyShare({ active: input.item.active, state }) && <EmptyShare active={input.item.active} close={input.close} />}
        {state.busy && <p role="status">{t('Loading…')}</p>}
        </div>
        <DialogClose onClose={input.close} />
    </dialog>;
}

function emptyShare({ active, state }: { active: boolean; state: ReturnType<typeof useMediaShare> }) {
    return !state.busy && state.status && (active ? !state.destination : !state.status.shares.length);
}

/** Says why there is nothing to do here, and where to go when a sharing service is what is missing. */
function EmptyShare({ active, close }: { active: boolean; close(): void }) {
    const t = useT();
    if (!active) return <p role="status">{t('There are no share links for this file.')}</p>;
    return <div role="status">
        <p>{t('No sharing service is available yet. Turn one on in Agent Plugins, then open Share again.')}</p>
        <a href="#/addons/agent-plugins" onClick={close}>{t('Agent Plugins')}</a>
    </div>;
}

function ShareCreate({ state }: { state: ReturnType<typeof useMediaShare> }) {
    const t = useT();
    return <div className="media-share-actions">
        {state.provider?.expiry && <div className="media-share-expiry"><ShareExpiryControls useShareExpiry={state.useExpiry}
            kit={{ Button: NoExpiryAcknowledgement, Select: 'select' }} copy={shareExpiryCopy({ t })}
            status="active" choices={shareExpiryChoices} showExpired={false} /></div>}
        <button type="button" onClick={state.create} disabled={state.busy}>{t('Create share link')}</button>
    </div>;
}
function NoExpiryAcknowledgement() { return null; }
function providerOption({ id, label }: { id: string; label: string }) { return { value: id, label }; }
type RecordProps = Parameters<typeof MediaShareRecord>[0];
function renderRecord({ labels, ...input }: Omit<RecordProps, 'share' | 'label'> & { labels: ReadonlyMap<string, string> }, share: ShareRecord) {
    const label = labels.get(share.provider) ?? share.provider;
    return <MediaShareRecord key={share.provider} {...input} share={share} label={label} />;
}

function MediaShareRecord(input: { share: ShareRecord; label: string; busy: boolean; now: number; revoke(input: { provider: string }): Promise<void> }) {
    const { t, locale } = useI18n();
    const state = useShareRecord(input);
    const expiry = input.share.expiresAt === undefined ? undefined : formatDate({ value: new Date(input.share.expiresAt).getTime(), locale });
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
