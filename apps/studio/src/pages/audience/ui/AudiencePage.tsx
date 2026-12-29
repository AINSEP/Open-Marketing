import { RemixIcon, useI18n, useT } from '@jini-ai/ui';
import { Select } from '@jini-ai/ui/admin-widgets';
import { agentHandle, agentHandleSegment } from '@jini-ai/core/agent-handles';
import { IconButton } from '@jini-ai/ui-kit/react';
import { useAudience, useDetailHeading } from '../model/audience.hooks.js';
import type { AudienceProps, AudienceRowView, Segment } from '../model/audience.hooks.js';
import { useSendTarget } from '../model/send-target.hooks.js';
import { connectionOptions, keepSelected, AccountLink, AccountCheck, AdChoiceField } from '../../../entities/integrations/index.js';
import { LoadFailureNotice } from '@jini-ai/ui/panel-kit';
import { selectChange } from '../../../shared/ui/select-change.js';
import { InlineCopy } from '../../../widgets/workspace-canvas/index.js';
import './audience.css';

type Audience = ReturnType<typeof useAudience>;

/** Contacts and leads in one table. Email visibility follows the current owner preference. */
export function AudiencePage(props: AudienceProps) {
  const t = useT();
  const audience = useAudience(props);
  const heading = useDetailHeading({ selection: audience.selection, visible: Boolean(audience.detail || audience.contact) });
  if (audience.initialLoading) return <section className="settings-card audience-page" data-shell-surface="card" aria-label={t('Audience')}><Status audience={audience} /></section>;
  const empty = !audience.busy && !audience.error && audience.rows.length === 0;
  return <section className="settings-card audience-page" data-shell-surface="card" aria-label={t('Audience')}>
    <form className="audience-filters" onSubmit={audience.search} role="search">
      <label>{t('Search by name or source')} <input className="jini-input" name="query" maxLength={100} defaultValue={audience.filters.query} /></label>
      <button type="submit">{t('Search')}</button>
      <label>{t('Saved list')} <select className="jini-input" value={audience.filters.segmentId} onChange={audience.chooseSegment} data-agent-element="audience-segment">
        <option value="">{t('Everyone')}</option>{audience.segments.map(renderSegment)}
      </select></label>
    </form>
    <SaveSegment onSave={audience.onSaveSegment} busy={audience.busy} />
    <Status audience={audience} />
    {audience.actions && <SegmentActions actions={audience.actions} busy={audience.busy} api={props.api} runtime={props.runtime} />}
    {empty ? <EmptyPeople filters={audience.filters} /> : <PeopleTable rows={audience.rows} emails={audience.emails} />}
    {audience.contact && <ContactDetail contact={audience.contact} heading={heading} />}
    {audience.detail && <Detail detail={audience.detail} busy={audience.busy} heading={heading} />}
  </section>;
}

/** An untouched list is not a failed search. */
function EmptyPeople({ filters }: { filters: Audience['filters'] }) {
  const t = useT();
  return <p>{filters.query || filters.segmentId ? t('No people match.') : t('No people yet')}</p>;
}

function Status({ audience }: { audience: Audience }) {
  const t = useT();
  return <>
    {audience.busy && <p role="status">{t('Loading audience…')}</p>}
    {audience.error && (audience.retry ? <LoadFailureNotice retryLabel={t('Try again')} retryingLabel={t('Trying again…')} message={t(audience.error)} onRetry={audience.retry} /> : <p role="alert">{t(audience.error)}</p>)}
    {audience.notice && <p role="status">{t('Sent to the ad platform: {accepted} accepted, {skipped} skipped.', { accepted: String(audience.notice.accepted), skipped: String(audience.notice.skipped) })}</p>}
  </>;
}

/** React map ABIs; handlers come from the model. */
const renderSegment = ((segment: Segment) => <option key={segment.segmentId} value={segment.segmentId}>{segment.name}</option>) satisfies Parameters<Segment[]['map']>[0];
const renderRow = ((row: AudienceRowView) => <Row key={row.key} row={row} />) satisfies Parameters<AudienceRowView[]['map']>[0];
const renderTag = ((item: NonNullable<Audience['detail']>['tags'][number]) => <TagItem key={item.tag} item={item} />) satisfies Parameters<NonNullable<Audience['detail']>['tags']['map']>[0];

function renderRowTag({ tag }: { tag: string }) {
  return <span className="audience-tag" key={tag}>{tag}</span>;
}

function PeopleTable({ rows, emails }: { rows: AudienceRowView[]; emails: Audience['emails'] }) {
  const t = useT();
  return <div className="measure-table-scroll" role="region" aria-label={t('People')} tabIndex={0}>
    {emails.failed && <p role="status">{t('Contact email addresses could not be loaded.')}</p>}
    <table className="measure-table"><thead><tr>
      <th scope="col">{t('Full name')}</th>{emails.bySubject && <th scope="col">{t('Email')}</th>}
      <th scope="col">{t('Source')}</th><th scope="col">{t('Stage')}</th><th scope="col">{t('Tags')}</th><th scope="col">{t('Added')}</th>
    </tr></thead><tbody>{rows.map(renderRow)}</tbody></table>
  </div>;
}

function Row({ row }: { row: AudienceRowView }) {
  const { t, locale } = useI18n();
  const added = row.added ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(row.added) : '';
  const name = row.kind === 'contact' ? t('No name yet') : row.name ?? t('Unnamed lead');
  return <tr className="audience-person" onClick={row.onSelect} data-agent-selection="row" data-agent-selection-id={row.id}>
    <th scope="row"><button type="button" className="link-button" title={name}
      {...agentHandle({ handle: 'audience-row-' + agentHandleSegment({ value: row.id }) }, { label: name, role: 'button' })}>{name}</button></th>
    {row.email !== undefined && <td>{row.email}</td>}
    <td>{row.source}</td><td>{row.stage ? t(row.stage) : ''}</td><td><div className="audience-tags">{row.tags.map(renderRowTag)}</div></td><td>{added}</td>
  </tr>;
}

type DetailHeading = { heading: ReturnType<typeof useDetailHeading> };

function ContactDetail({ contact, heading }: DetailHeading & { contact: NonNullable<Audience['contact']> }) {
  const { t, locale } = useI18n();
  return <aside className="audience-detail" aria-label={t('Details')}>
    <h3 ref={heading} tabIndex={-1}>{t('No name yet')}</h3>
    {contact.createdAt > 0 && <p>{t('Added')}: {new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(contact.createdAt)}</p>}
  </aside>;
}

function Detail({ detail, busy, heading }: DetailHeading & { detail: NonNullable<Audience['detail']>; busy: boolean }) {
  const t = useT();
  return <aside className="audience-detail" aria-label={t('Details')}>
    <h3 ref={heading} tabIndex={-1}>{detail.name ?? t('Unnamed lead')}</h3>
    {detail.source && <p>{t('Source')}: {detail.source}</p>}
    <div className="audience-tag-editor">
      {detail.tags.length > 0 && <ul className="audience-tags" aria-label={t('Tags')}>{detail.tags.map(renderTag)}</ul>}
      <form onSubmit={detail.onAddTag}>
        <input aria-label={t('New tag')} placeholder={t('New tag')} className="jini-input" name="tag" maxLength={64} required />
        <IconButton type="submit" variant="ghost" className="om-icon-button" label={t('Add tag')} disabled={busy}><RemixIcon name="add-line" size={18} /></IconButton>
      </form>
    </div>
  </aside>;
}

function TagItem({ item }: { item: NonNullable<Audience['detail']>['tags'][number] }) {
  const t = useT();
  return <li className="audience-tag">{item.tag}<IconButton variant="ghost" className="om-icon-button" label={t('Remove tag {tag}', { tag: item.tag })} onPress={item.onRemove}><RemixIcon name="close-line" size={16} /></IconButton></li>;
}

/** The search text in use becomes part of the saved rules, together with whatever is filled in here. */
function SaveSegment({ onSave, busy }: { onSave: Audience['onSaveSegment']; busy: boolean }) {
  const t = useT();
  return <details className="audience-save-segment">
    <summary>{t('Save this list')}</summary>
    <form className="audience-filters" onSubmit={onSave} aria-label={t('Save this list')}>
      <label>{t('List name')} <input className="jini-input" name="name" maxLength={120} required /></label>
      <label>{t('Stage')} <select className="jini-input" name="stage">
        <option value="">{t('Any stage')}</option>
        <option value="new">{t('New')}</option><option value="qualified">{t('Qualified')}</option><option value="won">{t('Won')}</option>
        <option value="disqualified">{t('Disqualified')}</option><option value="spam">{t('Spam')}</option>
      </select></label>
      <label>{t('Tag')} <input className="jini-input" name="tag" maxLength={64} /></label>
      <label>{t('Added within days')} <input className="jini-input" name="days" type="number" min={1} max={365} /></label>
      <button type="submit" disabled={busy}>{t('Save this list')}</button>
    </form>
  </details>;
}

function SegmentActions({ actions, busy, api, runtime }: AudienceProps & { actions: NonNullable<Audience['actions']>; busy: boolean }) {
  const t = useT();
  const send = useSendTarget({ api, runtime });
  const empty = !send.loading && !send.failed && !send.target && send.connections.length === 0;
  return <div className="audience-segment">
    <form onSubmit={actions.onSend} aria-label={t('Send this list to an ad platform')}>
      <h3>{t('Send this list to an ad platform')}</h3>
      {send.failed && <LoadFailureNotice retryLabel={t('Try again')} retryingLabel={t('Trying again…')} message={t('Connections could not be loaded.')} onRetry={send.retry} />}
      {empty ? <p><InlineCopy template={t('No connections available. {link} to connect an account, then return here.')} values={{ '{link}': <AgentPluginsLink /> }} /></p> : <SendFields send={send} />}
      <button type="submit" disabled={busy || !send.target || !send.accountId || !send.audienceId}>{t('Send to audience')}</button>
    </form>
    <button type="button" disabled={busy} onClick={actions.onDelete}>{t('Delete this list')}</button>
  </div>;
}

function AgentPluginsLink() {
  const t = useT();
  return <a href="#/addons/agent-plugins">{t('Open Agent Plugins')}</a>;
}

function SendFields({ send }: { send: ReturnType<typeof useSendTarget> }) {
  const t = useT();
  const value = send.target?.connectionId ?? '';
  const listed = connectionOptions({ connections: send.connections });
  const options = keepSelected({ options: listed, value, label: t('{name} (not connected)', { name: send.target?.name ?? value }) });
  return <>
    <label>{t('Connection')}<Select aria-label={t('Connection')} agentHandle="audience-send-connection" value={value} onChange={selectChange({ change: send.chooseConnection })}
      options={[{ value: '', label: t('Choose a connection') }, ...options]} disabled={send.loading} translate={t} /></label>
    <input type="hidden" name="pluginId" value={send.target?.pluginId ?? ''} />
    <input type="hidden" name="connectionId" value={value} />
    <AdChoiceField choices={send.accounts} value={send.accountId} change={send.changeAccount} name="accountId" required className="jini-input"
      agentHandle="audience-send-account" hintId="audience-account-help" translate={t}
      hint={<>{send.accountName && <strong>{send.accountName}. </strong>}{t('Find it in your ad platform’s account settings or account menu.')}</>}
      text={{ label: t('Ad account'), numberLabel: t('Ad account number'), choose: t('Choose an ad account'), loading: t('Loading…'),
        failed: t('The list could not be loaded. Type the number instead.'), empty: t('The list is empty. Type the number instead.'),
        shortened: t('The list is shortened. If yours is missing, type its number.') }} />
    <AccountCheck check={send.accountCheck} accountId={send.accountId} translate={t} />
    <AccountLink link={send.accountLink} translate={t} agentHandle="audience-send-link-account" />
    <AdChoiceField choices={send.audiences} value={send.audienceId} change={send.changeAudience} name="audienceId" required className="jini-input"
      agentHandle="audience-send-audience" hintId="audience-id-help" translate={t}
      hint={t('Find it in your ad platform’s audience list, next to the audience or in its details.')}
      text={{ label: t('Audience'), numberLabel: t('Audience number'), choose: t('Choose an audience'), loading: t('Loading…'),
        failed: t('The list could not be loaded. Type the number instead.'), empty: t('The list is empty. Type the number instead.'),
        shortened: t('The list is shortened. If yours is missing, type its number.') }} />
  </>;
}
