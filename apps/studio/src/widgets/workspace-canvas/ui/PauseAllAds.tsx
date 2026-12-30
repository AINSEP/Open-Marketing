import { useId } from 'react';
import { useI18n } from '@jini-ai/ui';
import { formatDateTime } from '../../../shared/ui/format-date.js';
import { Badge, Button, TextField } from '@jini-ai/ui-kit/react';
import { usePauseAllAds, type PauseAllAdsProps } from './PauseAllAds.hooks.js';

/** Owner controls on Campaign safety use the same account safety service as chat. */
export function PauseAllAds(props: PauseAllAdsProps) {
  const { t, locale } = useI18n();
  const control = usePauseAllAds(props);
  const reasonId = useId();
  const time = control.halt?.at == null ? undefined : new Date(control.halt.at);
  return <form onSubmit={control.submit}>
    <TextField label={t('Ad account to pause')} value={control.account} onValueChange={control.change} disabled={control.pending} />
    {!control.halted && <p id={reasonId}>{control.canHalt ? t('Pauses every ad in this account, not just one campaign.')
      : t('Pauses every ad in this account, not just one campaign. Enter its ID to turn on the button.')}</p>}
    {control.halted && <div>
      <Badge tone="warning">{t('Halted')}</Badge>
      {time && <> <time dateTime={time.toISOString()}>{formatDateTime({ value: time.getTime(), locale })}</time></>}
      <p id={reasonId}>{t('You paused all ads for this account. Nothing new is sent until you resume them.')}</p>
    </div>}
    <Button type="submit" variant="primary" pending={control.pending} disabled={!control.canHalt}
      attrs={{ 'aria-describedby': reasonId }}>{t('Pause all ads')}</Button>
    {control.halted && control.halt && <Button type="button" variant="primary" pending={control.pending}
      agentHandle={false} attrs={{ 'data-agent-private': true }} onPress={control.resume}>{t('Resume ads')}</Button>}
    {control.message && <p role="status">{t(control.message)}</p>}
  </form>;
}
