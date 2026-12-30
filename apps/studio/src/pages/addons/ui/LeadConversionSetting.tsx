import { useT } from '@jini-ai/ui';
import { Switch } from '@jini-ai/ui-kit/react';
import type { IntegrationsPageProps } from '../model/integrations.hooks.js';
import { useLeadConversionSetting } from '../model/lead-conversion-setting.hooks.js';

/** A single owner preference beside the grants and the destination mappings. */
export function LeadConversionSetting(props: Pick<IntegrationsPageProps, 'api' | 'runtime'>) {
  const t = useT();
  const { setting, waiting, failed, toggle } = useLeadConversionSetting(props);
  return <section className="settings-card" data-shell-surface="card">
    <Switch label={t('Share qualified and won lead conversions')} checked={setting?.enabled ?? false}
      disabled={waiting || !setting} onCheckedChange={toggle} />
    {setting && !setting.hasAccountAccess && <p role="status">{t('Connect an ad account and grant conversion access before leads can be shared.')}</p>}
    {failed && <p role="alert">{t('Lead conversion settings unavailable.')}</p>}
  </section>;
}
