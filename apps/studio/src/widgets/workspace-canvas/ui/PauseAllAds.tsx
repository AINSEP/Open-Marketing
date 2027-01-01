import { useId, useState } from 'react';
import { useI18n } from '@jini-ai/ui';
import { formatDateTime } from '../../../shared/ui/format-date.js';
import { Badge, Button, Dialog, Menu } from '@jini-ai/ui-kit/react';
import { AdChoiceField } from '../../../entities/integrations/index.js';
import { useHaltAccounts, usePauseAllAds, type PauseAllAdsProps } from './PauseAllAds.hooks.js';

/** An account-wide stop is kept one step away from the campaign list, behind a menu. */
export function PauseAllAdsMenu(props: PauseAllAdsProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(false);
  return <>
    <Menu label={t('Account actions')} items={[{ id: 'pause-all-ads', label: t('Pause all ads…'), onPress: () => { setOpened(true); setOpen(true); } }]} />
    {/* Kept mounted once opened: closing must not drop a pause that is still being confirmed. */}
    {opened && <Dialog open={open} title={t('Pause all ads')} className="pause-ads-dialog" closeLabel={t('Close')} closeIcon onClose={() => setOpen(false)}>
      <PauseAllAds {...props} />
    </Dialog>}
  </>;
}

/** Owner controls on Campaign safety use the same account safety service as chat. */
export function PauseAllAds(props: PauseAllAdsProps) {
  const { t, locale } = useI18n();
  const control = usePauseAllAds(props);
  const reasonId = useId();
  const hintId = useId();
  const accounts = useHaltAccounts(props);
  const time = control.halt?.at == null ? undefined : new Date(control.halt.at);
  return <form onSubmit={control.submit}>
    <fieldset disabled={control.pending}>
      <AdChoiceField choices={accounts} value={control.account} change={control.change} hint={null} hintId={hintId}
        agentHandle="pause-all-ads-account" translate={t} text={{ label: t('Ad account to pause'), numberLabel: t('Ad account ID'),
          choose: t('Choose an ad account'), loading: t('Loading your ad accounts…'), failed: t('The ad account list could not be read. Enter the ID.'),
          empty: t('No ad accounts were found. Enter the ID.'), shortened: t('The list is not complete. An account that is not listed can be typed here.') }} />
    </fieldset>
    {!control.halted && <p id={reasonId}>{control.canHalt ? t('Pauses every ad in this account, not just one campaign.')
      : t('Pauses every ad in this account, not just one campaign. Pick the account to turn on the button.')}</p>}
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
