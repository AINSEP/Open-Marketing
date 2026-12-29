import { useT } from '@jini-ai/ui';
import type { SaveFailureReason } from './local-storage-settings.hooks.js';

export function SaveFailure({ reason }: { reason: SaveFailureReason }) {
  const t = useT();
  return <p role="alert" className="save-failure">{reason === 'signed_out'
    ? <><span>{t("Not saved. This browser isn't signed in.")}</span> <a href="/signin">{t('Sign in')}</a></>
    : t('Not saved. Try again.')}</p>;
}
