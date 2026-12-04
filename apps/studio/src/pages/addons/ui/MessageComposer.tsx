import { useT } from '@jini-ai/ui';
import { Select } from '@jini-ai/ui/admin-widgets';
/** Owner message composer; sending always goes through om_message_send and its exact Allow/Cancel card. */
import { useMessageComposer } from '../model/message-composer.hooks.js';
import type { MessageComposerProps } from '../model/message-composer.hooks.js';
import { ApprovalCard } from '../../../features/approve/index.js';
import { selectChange } from '../../../shared/ui/select-change.js';

export function MessageComposer(props: MessageComposerProps) {
  const t = useT();
  const composer = useMessageComposer(props);
  return <section className="settings-card" aria-label={t('Send a message')}><h2>{t('Send a message')}</h2>
    {props.connectionsError && <p role="status" className="error-notice">{props.connectionsError}</p>}
    {!props.connections.length && !props.connectionsError && <p className="muted">{t('No messaging connection is available. Save credentials and bind the account first.')}</p>}
    <form data-agent-element="message-submit" onSubmit={composer.submit}><fieldset disabled={composer.locked}>
      <label>{t('Contact phone')}<input data-agent-element="message-change-phone" type="tel" value={composer.phone} onChange={composer.changePhone} maxLength={16} placeholder="+15555550100" /></label>
      <button data-agent-element="message-lookup" type="button" onClick={composer.lookup} disabled={!composer.phone}>{t('Find contact')}</button>
      {composer.contact && <p role="status">{t('OM contact {id}', { id: composer.contact.subjectId })}</p>}
      <label>{t('Connection')}<Select aria-label={t('Connection')} agentHandle="message-change-connection" value={composer.connection} onChange={selectChange({ change: composer.changeConnection })} options={composer.options} disabled={composer.locked} translate={t} /></label>
      <label>{t('Message')}<textarea data-agent-element="message-change-text" value={composer.content} onChange={composer.changeText} onBlur={composer.preview} maxLength={1600} rows={4} /></label>
      {composer.segments !== null && <p>{composer.segments === 1 ? t('{count} segment', { count: composer.segments }) : t('{count} segments', { count: composer.segments })}</p>}
      <label>{t('Consent purpose')}<input data-agent-element="message-change-purpose" value={composer.purpose} onChange={composer.changePurpose} maxLength={256} /></label>
      <label>{t('Intent')}<Select aria-label={t('Intent')} agentHandle="message-change-intent" value={composer.intent} onChange={selectChange({ change: composer.changeIntent })} disabled={composer.locked} translate={t}
        options={[{ value: 'marketing', label: t('Marketing') }, { value: 'transactional', label: t('Transactional') }]} /></label>
      <label>{t('Maximum cost (USD cents)')}<input data-agent-element="message-change-max-cost" type="number" min={1} step={1} value={composer.maxCost} onChange={composer.changeMaxCost} /></label>
      <button data-agent-element="message-review-send" type="submit" className="primary-button">{t('Review and send')}</button>
    </fieldset></form>
    {composer.status && <p role="status">{composer.status}</p>}
    {composer.card && <ApprovalCard key={composer.card.cardId} card={composer.card} api={props.api} runtime={props.runtime} sample={false} />}
    {composer.operationId && <button data-agent-element="message-check-status" type="button" onClick={composer.checkStatus} disabled={composer.busy}>{t('Check send status')}</button>}
  </section>;
}
