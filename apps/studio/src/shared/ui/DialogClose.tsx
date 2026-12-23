import { RemixIcon, useT } from '@jini-ai/ui';

/** The corner X every Studio-built dialog closes with. */
export function DialogClose({ onClose }: { onClose(): void }) {
  const t = useT();
  return <button className="dialog-close" type="button" onClick={onClose} aria-label={t('Close')} title={t('Close')}><RemixIcon name="close-line" /></button>;
}
