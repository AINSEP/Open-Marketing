import { useT } from '@jini-ai/ui';
import { Button, TextField } from '@jini-ai/ui-kit/react';
import { useGenerationLimit, type GenerationLimitProps } from './GenerationLimit.hooks.js';

export function GenerationLimit(props: GenerationLimitProps) {
  const t = useT();
  const limit = useGenerationLimit(props);
  return <div className="settings-card" ref={limit.control} data-generation-allowance={props.kind ? undefined : ''} data-agent-private="">
    {props.kind === 'paid-sending' && <h3>{t('Paid sending')}</h3>}
    {limit.editing ? <form onSubmit={limit.submit}>
      <TextField label={t('Daily limit (USD)')} value={limit.draft} onValueChange={limit.change} disabled={limit.pending} />
      <div className="section-heading">
        <Button type="submit" variant="primary" pending={limit.pending} disabled={!limit.canSave}>{t('Save limit')}</Button>
        <Button variant="ghost" disabled={limit.pending} onPress={limit.cancel}>{t('Cancel')}</Button>
      </div>
    </form> : <Button variant="secondary" pending={limit.pending} onPress={limit.open}>{t('Change limit')}</Button>}
    {limit.message && <p role="status">{t(limit.message)}</p>}
  </div>;
}
