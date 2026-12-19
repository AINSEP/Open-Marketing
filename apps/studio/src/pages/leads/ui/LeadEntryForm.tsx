import { useT } from '@jini-ai/ui';
import type { FormEventHandler } from 'react';
import { leadConsentCopy } from '../model/lead-entry.js';

/** Inline local entry stays on the existing inbox page. It does not grant permission to contact. */
// JINI gap: Select cannot supply a native name and defaultValue for consent submission and form reset.
export function LeadEntryForm({ busy, onSubmit }: { busy: boolean; onSubmit: FormEventHandler<HTMLFormElement> }) {
  const t = useT();
  return <form className="settings-card" onSubmit={onSubmit}>
    <label>{t('Lead name')}<input className="jini-input" name="name" maxLength={160} required /></label>
    <label>{t('Lead email')}<input className="jini-input" name="email" type="email" maxLength={320} /></label>
    <label>{t('Lead phone (international)')}<input className="jini-input" name="phone" type="tel" maxLength={128} /></label>
    <label>{t('Lead source')}<input className="jini-input" name="source" maxLength={160} required /></label>
    <label>{t('Declared consent')}<select className="jini-input" name="consent" defaultValue="unknown">
      <option value="unknown">{t(leadConsentCopy.unknown)}</option>
      <option value="not_granted">{t(leadConsentCopy.not_granted)}</option>
      <option value="reported_granted">{t(leadConsentCopy.reported_granted)}</option>
    </select></label>
    <button className="jini-btn jini-btn-primary" type="submit" disabled={busy}>{t('Add lead')}</button>
  </form>;
}
