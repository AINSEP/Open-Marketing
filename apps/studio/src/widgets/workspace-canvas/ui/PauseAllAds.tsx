import { useT } from '@jini-ai/ui';
import { Button, TextField } from '@jini-ai/ui-kit/react';
import { usePauseAllAds, type PauseAllAdsProps } from './PauseAllAds.hooks.js';

/** Owner control on Campaign safety; it calls the same halt service as the assistant tool. */
export function PauseAllAds(props: PauseAllAdsProps) {
  const t = useT();
  const halt = usePauseAllAds(props);
  return <form onSubmit={halt.submit}>
    <TextField label={t('Ad account ID')} value={halt.account} onValueChange={halt.change} disabled={halt.pending} />
    <Button type="submit" variant="primary" pending={halt.pending} disabled={!halt.canHalt}>{t('Pause all ads')}</Button>
    {halt.message && <p role="status">{t(halt.message)}</p>}
  </form>;
}
