import { RemixIcon, useI18n, useT } from '@jini-ai/ui';
import { Select } from '@jini-ai/ui-kit/react';
import { agentHandle, agentHandleSegment } from '@jini-ai/core/agent-handles';
import { LeadEntryForm } from './LeadEntryForm.js';
import { leadConsentCopy } from '../model/lead-entry.js';
import { useLeads } from '../model/leads.hooks.js';
import { LoadFailureNotice } from '@jini-ai/ui/panel-kit';
import { ListFilter } from '../../../shared/ui/ListFilter.js';
import { useListFilter } from '../../../shared/ui/list-filter.hooks.js';
import type { FilterableItem } from '../../../shared/ui/list-filter.rules.js';
import { leadSourceLabels } from '../../../shared/ui/lead-source.js';
import type { LeadRowProps, LeadsProps } from '../model/leads.hooks.js';
import './leads.css';

/** First 50 leads; history remains available through the shared assistant/CLI tools. */
export function LeadsPage(props: LeadsProps) {
  const t = useT();
  const inbox = useLeads(props);
  const { visible, filter } = useListFilter({ items: inbox.rows, fieldsOf: leadFields, labelOf: stageLabel, element: 'leads-search' });
  return <section className="settings-card lead-inbox" data-shell-surface="card" aria-label={t("Lead inbox")}>
    <h2>{t("Lead inbox")}</h2>
    <p>{t("First 50 enquiries. Attribution uses the last observed paid touch within 30 days.")}</p>
    <p><a className="leads-audience-link" href="#/audience">{t("Open Audience to search, segment and tag")}</a></p>
    <ListFilter filter={filter} />
    <form className="leads-tag-filter" onSubmit={inbox.filterTag}>
      <label>{t('Filter by tag')} <input key={inbox.tag ?? ''} className="jini-input" name="tag" maxLength={64} defaultValue={inbox.tag} /></label>
      <button type="submit"><RemixIcon name="filter-3-line" size={16} />{t('Filter')}</button>
      {inbox.scoped && <a href="#activity?tab=leads">{t('View all leads')}</a>}
    </form>
    {!inbox.scoped && <LeadEntryForm busy={inbox.busy} onSubmit={inbox.add} />}
    {inbox.busy && <p role="status">{t("Loading leads…")}</p>}
    {inbox.error && (inbox.retry ? <LoadFailureNotice retryLabel={t('Try again')} retryingLabel={t('Trying again…')} message={inbox.error} onRetry={inbox.retry} /> : <p role="alert">{inbox.error}</p>)}
    {!inbox.busy && !inbox.error && inbox.rows.length === 0 && <p className="leads-empty">{t("No leads yet.")}</p>}
    <ul aria-label={t("Leads")}>{visible.map(renderLead)}</ul>
  </section>;
}

const stages: Readonly<Record<string, string>> = { new: "New", qualified: "Qualified", won: "Won", disqualified: "Disqualified", spam: "Spam" };
/** A lead is found by its name, source, tags or source kind and filtered by its stage. */
function leadFields({ item }: { item: LeadRowProps }): FilterableItem {
  const { lead } = item;
  return { status: lead.stage, text: [lead.manual?.name, lead.manual?.source, leadSourceLabels[lead.source.kind], ...(lead.tags ?? [])] };
}
function stageLabel({ status }: { status: string }): string { return stages[status] ?? status; }

/** React map ABI; all event handlers are supplied by the model. */
const renderLead = ((row: LeadRowProps) => <LeadRow key={row.lead.leadId} {...row} />) satisfies Parameters<LeadRowProps[]['map']>[0];

/** Render scoped references only; no contact details or form answers enter the inbox.
 * One compact row: name, source chip, tags, stage, date. Consent shows only when it says something. */
function LeadRow(props: LeadRowProps) {
  const { t, locale } = useI18n();
  const { lead } = props;
  const label = lead.manual?.name ?? t(leadSourceLabels[lead.source.kind]);
  const consent = lead.manual && lead.manual.consent !== 'unknown' ? t(leadConsentCopy[lead.manual.consent]) : '';
  const added = lead.createdAt ? new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', year: 'numeric' }).format(lead.createdAt) : '';
  const enquiry = lead.source.kind === 'call' || lead.source.kind === 'booking';
  return <li className="lead-row" data-agent-selection="row" data-agent-selection-id={lead.leadId} {...agentHandle({ handle: 'lead-row-' + agentHandleSegment({ value: lead.leadId }) }, { label, role: 'region' })}>
    <strong className="lead-name">{label}</strong>
    <span className="lead-chips">
      {lead.manual && enquiry && <span className="lead-chip">{t(leadSourceLabels[lead.source.kind])}</span>}
      {lead.manual && !lead.tags?.includes(lead.manual.source) && <span className="lead-chip">{lead.manual.source}</span>}
      {props.tagLinks.map(renderTag)}
      {lead.attribution.campaign && <span className="lead-chip lead-chip-campaign">{t('Campaign-attributed')}</span>}
      {enquiry && !lead.attribution.campaign && <span className="lead-chip">{t('No ad click found for this contact')}</span>}
      {consent && <span className="lead-chip">{consent}</span>}
    </span>
    <span className="lead-stage">
      <Select className="jini-input" label={t('Stage for {reference}', { reference: label })} agentHandle={"lead-stage-" + lead.leadId}
        value={lead.stage} onValueChange={props.onChange} disabled={props.disabled}
        options={[{ value: 'new', label: t('New') }, { value: 'qualified', label: t('Qualified') }, { value: 'won', label: t('Won') },
          { value: 'disqualified', label: t('Disqualified') }, { value: 'spam', label: t('Spam') }]} />
    </span>
    {added && <time className="lead-date" dateTime={new Date(lead.createdAt!).toISOString()}>{added}</time>}
  </li>;
}

function renderTag({ tag, href }: LeadRowProps["tagLinks"][number]) {
  return <a key={tag} className="lead-chip" href={href}>{tag}</a>;
}
