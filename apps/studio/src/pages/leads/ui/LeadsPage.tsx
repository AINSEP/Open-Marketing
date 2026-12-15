import { useT } from '@jini-ai/ui';
import { agentHandle, agentHandleSegment } from '@jini-ai/core/agent-handles';
import { LeadEntryForm } from './LeadEntryForm.js';
import { leadConsentCopy } from '../model/lead-entry.js';
import { useLeads } from '../model/leads.hooks.js';
import type { LeadRowProps, LeadsProps } from '../model/leads.hooks.js';

const sourceKinds = { form: "Form submission", call: "Phone enquiry", booking: "Booking enquiry", manual: "Manual lead" };

/** First 50 leads; history remains available through the shared assistant/CLI tools. */
export function LeadsPage(props: LeadsProps) {
  const t = useT();
  const inbox = useLeads(props);
  return <section className="settings-card" aria-label={t("Lead inbox")}>
    <h2>{t("Lead inbox")}</h2>
    <p>{t("First 50 enquiries. Attribution uses the last observed paid touch within 30 days.")}</p>
    <form onSubmit={inbox.filterTag}>
      <label>{t('Filter by tag')} <input key={inbox.tag ?? ''} className="jini-input" name="tag" maxLength={64} defaultValue={inbox.tag} /></label>
      <button type="submit">{t('Filter')}</button>
      {inbox.scoped && <a href="#activity?tab=leads">{t('View all leads')}</a>}
    </form>
    {!inbox.scoped && <LeadEntryForm busy={inbox.busy} onSubmit={inbox.add} />}
    {inbox.busy && <p role="status">{t("Loading leads…")}</p>}
    {inbox.error && <p role="alert">{inbox.error}</p>}
    {!inbox.busy && !inbox.error && inbox.rows.length === 0 && <p>{t("No leads yet.")}</p>}
    <ul aria-label={t("Leads")}>{inbox.rows.map(renderLead)}</ul>
  </section>;
}

/** React map ABI; all event handlers are supplied by the model. */
const renderLead = ((row: LeadRowProps) => <LeadRow key={row.lead.leadId} {...row} />) satisfies Parameters<LeadRowProps[]['map']>[0];

/** Render scoped references only; no contact details or form answers enter the inbox. */
function LeadRow(props: LeadRowProps) {
  const t = useT();
  const campaign = props.lead.attribution.campaign;
  const manual = props.lead.manual;
  const label = manual?.name ?? t(sourceKinds[props.lead.source.kind]);
  return <li data-agent-selection="row" data-agent-selection-id={props.lead.leadId} {...agentHandle({ handle: 'lead-row-' + agentHandleSegment({ value: props.lead.leadId }) }, { label, role: 'region' })}>
    <p><strong>{label}</strong></p>
    {manual && <p>{sourceLine({ manual, tags: props.lead.tags })}{t(leadConsentCopy[manual.consent])}</p>}
    <p>{campaign ? t('Campaign-attributed') : t('Unattributed')}</p>
    {props.tagLinks.length > 0 && <ul aria-label={t('Tags')}>{props.tagLinks.map(renderTag)}</ul>}
    <label>{t('Stage for {reference}', { reference: label })}
      <select className="jini-input" data-agent-element={"lead-stage-" + props.lead.leadId} value={props.lead.stage} onChange={props.onChange} disabled={props.disabled}>
        <option value="new">{t("New")}</option><option value="qualified">{t("Qualified")}</option><option value="won">{t("Won")}</option>
        <option value="disqualified">{t("Disqualified")}</option><option value="spam">{t("Spam")}</option>
      </select>
    </label>
  </li>;
}

function renderTag({ tag, href }: LeadRowProps["tagLinks"][number]) {
  return <li key={tag}><a href={href}>{tag}</a></li>;
}

function sourceLine({ manual, tags }: { manual: NonNullable<LeadRowProps['lead']['manual']>; tags?: string[] }): string {
  return tags?.includes(manual.source) ? '' : manual.source + ' · ';
}
