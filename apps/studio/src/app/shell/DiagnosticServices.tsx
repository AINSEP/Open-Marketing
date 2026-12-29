import { PluginProviderSettingsDialog, type ProviderSettingFieldViewProps } from '@jini-ai/plugins/react/PluginProviderSettingsDialog';
import { useT } from '@jini-ai/ui';
import { LoadFailureNotice } from '@jini-ai/ui/panel-kit';
import { SecretInput } from '@jini-ai/ui/react-kit';
import { Button, Dialog } from '@jini-ai/ui-kit/react';
import { useDiagnosticServices, useServiceSettings, type ServicesHost } from './DiagnosticServices.hooks.js';
import { fieldChange, settingRequired, type DiagnosticService } from './diagnostic-services.rules.js';
import './DiagnosticServices.css';

/** Jini's admin field view carries every admin dictionary (about 160 KB), so these plain fields use its
 * secret input alone. Use `@jini-ai/admin`'s PluginProviderSettingField once it loads words lazily. */
function SettingField({ field, id, value, onChange, t }: ProviderSettingFieldViewProps) {
  const input = { id, value, onChange: fieldChange({ onChange }), 'aria-required': field.required };
  return <div className="field">
    <label className="field-label" htmlFor={id}>{t(field.label)}</label>
    <SettingInput field={field} input={input} t={t} />
    {field.hint && <p className="field-hint">{t(field.hint)}</p>}
  </div>;
}

type SettingInputProps = Pick<ProviderSettingFieldViewProps, 'field' | 't'> & {
  input: { id: string; value: string; onChange: ReturnType<typeof fieldChange>; 'aria-required': boolean };
};

function SettingInput({ field, input, t }: SettingInputProps) {
  if (field.options) return <select {...input} value={input.value || field.default}>{field.options.map(renderChoice.bind(null, { t }))}</select>;
  if (field.secret) return <SecretInput {...input} label={field.label} autoComplete="new-password" data-private="true" />;
  return <input type="text" autoComplete="off" {...input} />;
}

function renderChoice({ t }: Pick<ProviderSettingFieldViewProps, 't'>, option: { value: string; label: string }) {
  return <option key={option.value} value={option.value}>{t(option.label)}</option>;
}

const kit = { Button, Dialog, ProviderSettingField: SettingField };

export function DiagnosticServices(props: ServicesHost) {
  const t = useT();
  const { services, failed, open, setOpen, close, saved, reload, turnOff } = useDiagnosticServices(props);
  return <section aria-label={t('Diagnostic services')}>
    <h3>{t('Diagnostic services')}</h3>
    <p>{t('Nothing is sent to a service until its key is saved here.')}</p>
    {failed && <LoadFailureNotice message={t('Could not load diagnostic services.')} retryLabel={t('Try again')} retryingLabel={t('Trying again…')}
      onRetry={reload} />}
    <ul className="diagnostic-services">{services?.map(renderRow.bind(null, { setUp: setOpen, turnOff }))}</ul>
    {open && <ServiceDialog {...props} service={open} close={close} saved={saved} />}
  </section>;
}

type RowProps = { service: DiagnosticService; setUp(service: DiagnosticService): void; turnOff(service: DiagnosticService): void };

function renderRow(actions: Omit<RowProps, 'service'>, service: DiagnosticService) {
  return <ServiceRow key={service.id} {...actions} service={service} />;
}

function ServiceRow({ service, setUp, turnOff }: RowProps) {
  const t = useT();
  return <li aria-label={service.name}>
    <strong>{service.name}</strong> <span>{service.saved ? t('Saved') : t('Not set')}</span>
    <p>{t(service.row.card.intro)}</p>
    <button type="button" className="jini-obs-button" onClick={setUp.bind(null, service)}>{t('Set up')}</button>
    {service.saved && <button type="button" className="jini-obs-button" onClick={turnOff.bind(null, service)}>{t('Turn off')}</button>}
  </li>;
}

function ServiceDialog(props: ServicesHost & { service: DiagnosticService; close(): void; saved(): void }) {
  const { useSettings, useProviderFocus } = useServiceSettings(props);
  return <PluginProviderSettingsDialog plugin={props.service} agentHandleBase={'diagnostic-service-' + props.service.id} kit={kit}
    onClose={props.close} onSaved={props.saved} useSettings={useSettings} useProviderSettingsFocusHook={useProviderFocus}
    providerSettingRequiredHere={settingRequired} legacyCredentialKey="" />;
}
