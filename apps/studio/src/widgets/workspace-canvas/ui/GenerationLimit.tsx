import { secretControlAttrs } from '@jini-ai/core/agent-handles';
import { useT } from '@jini-ai/ui';
import { Button, TextField } from '@jini-ai/ui-kit/react';
import { useGenerationLimit, type GenerationLimitProps } from './GenerationLimit.hooks.js';

type Limit = ReturnType<typeof useGenerationLimit>;

/** The Change limit control; it lives inside the card of the limit it changes. */
export function GenerationLimit(props: GenerationLimitProps) {
  return <LimitControl limit={useGenerationLimit(props)} generation label="Change limit" field="Daily generation limit (USD)" />;
}

/** The paid-sending Change sending limit control, for placing inside the ledger's Paid-sending card. */
export function PaidSendingLimit(props: Omit<GenerationLimitProps, 'kind'>) {
  return <LimitControl limit={useGenerationLimit({ ...props, kind: 'paid-sending' })} label="Change sending limit" field="Daily paid-sending limit (USD)" />;
}

/** Paid sending is its own card: what it is, today's cap, and its own button. */
export function PaidSendingCard(props: Omit<GenerationLimitProps, 'kind'>) {
  const t = useT();
  const limit = useGenerationLimit({ ...props, kind: 'paid-sending' });
  return <section className="settings-card allowance-card" data-shell-surface="card" aria-label={t('Paid sending')}>
    <h2>{t('Paid sending')}</h2>
    <p>{t('The most money Open Marketing may spend each day on sending paid messages for you.')}</p>
    {limit.current && <dl><div><dt>{t('Daily allowance')}</dt><dd>{t('{amount}/day', { amount: limit.current })}</dd></div></dl>}
    <LimitControl limit={limit} label="Change sending limit" field="Daily paid-sending limit (USD)" />
  </section>;
}

function LimitControl(props: { limit: Limit; label: string; field: string; generation?: boolean }) {
  const t = useT();
  const { limit } = props;
  return <div className="allowance-action" ref={limit.control} {...secretControlAttrs({ attrs: { 'data-generation-allowance': props.generation ? '' : undefined } })}>
    {limit.editing ? <form onSubmit={limit.submit}>
      <TextField label={t(props.field)} value={limit.draft} onValueChange={limit.change} disabled={limit.pending} />
      <div className="section-heading">
        <Button type="submit" variant="primary" pending={limit.pending} disabled={!limit.canSave}>{t('Save limit')}</Button>
        <Button variant="ghost" disabled={limit.pending} onPress={limit.cancel}>{t('Cancel')}</Button>
      </div>
    </form> : <Button variant="secondary" pending={limit.pending} onPress={limit.open}>{t(props.label)}</Button>}
    {limit.message && <p role="status">{t(limit.message)}</p>}
  </div>;
}

/** Show what the limit covers and link to the settings tab that owns it. */
export function GenerationAllowanceLink({ allowance }: { allowance: string }) {
  const t = useT();
  return <div className="overview-limit">
    <span>{t('AI images and videos: {amount} left today', { amount: allowance })}</span>
    <a href="#settings?tab=allowance">{t('Change limit')}</a>
  </div>;
}
