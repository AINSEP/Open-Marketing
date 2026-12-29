import { ByokProviderForm, ProviderChipGroup, RemixIcon, useT } from '@jini-ai/ui';
import { LoadFailureNotice } from '@jini-ai/ui/panel-kit';
import { Select } from '@jini-ai/ui-kit/react';
import type { ByokConfig } from '@jini-ai/core/contracts/execution';
import type { Runtime } from '../../widgets/om-chat/index.js';
import type { useAgentRuntimes } from './ai-agents.hooks.js';
import { providerPreset, useModelKeys, type ModelKeysHost } from './model-providers.hooks.js';
import { pluginSetupHref } from './runtime.rules.js';
import '@jini-ai/ui/settings-dialog.css';

const noDiscovery = { status: 'idle' } as const;
const noTest = { status: 'idle' } as const;
// OM has no connection probe; Jini requires the callback and its button is hidden in ai-agents.css.
function noConnectionTest() {}

type Page = ReturnType<typeof useAgentRuntimes>;

/** The API tab: pick a provider, keep its key, pick its model. Jini draws the chips and the key card. */
export function ModelProviders({ page, host }: { page: Page; host: ModelKeysHost }) {
  const t = useT();
  const keys = useModelKeys({ runtimes: page.models, chosen: page.selectedModelRuntime, host });
  const shown = keys.shown;
  if (!shown) return <p className="muted">{t('Installed add-ons will appear here. Upload a ZIP or folder to add one.')}</p>;
  const presets = page.models.map(item => providerPreset({ runtime: item }));
  return <div className="ai-api">
    <ProviderChipGroup label={t('Provider')} presets={presets} selectedPresetId={shown.id} configuredPresetIds={keys.configured}
      onSelect={keys.show} configuredLabel={t('Connected')} unsetLabel={t('Disconnected')} agentHandle="ai-agents-provider" />
    {keys.loading && <p role="status">{t('Loading connection options…')}</p>}
    {keys.failed && <LoadFailureNotice message={t('API keys could not be loaded.')} retryLabel={t('Try again')} retryingLabel={t('Trying again…')} onRetry={keys.retry} />}
    {keys.key === null && !keys.failed && <p><a href={pluginSetupHref(shown)}><RemixIcon name="settings-3-line" size={16} /> {t('Manage')}</a></p>}
    {keys.key && <ProviderKey page={page} shown={shown} keys={keys} />}
    <ModelChoice page={page} shown={shown} />
  </div>;
}

function ProviderKey({ page, shown, keys }: { page: Page; shown: Runtime; keys: ReturnType<typeof useModelKeys> }) {
  const t = useT();
  const preset = providerPreset({ runtime: shown, key: keys.key });
  const config: ByokConfig = { protocol: preset.protocol, providerId: shown.id, baseUrl: '', apiKey: keys.draft, model: page.selectionFor({ runtime: shown }).model ?? '' };
  const saved = keys.key?.saved === true;
  return <form className="ai-api-key" onSubmit={keys.save} data-agent-private="true">
    <ByokProviderForm config={config} preset={preset} onConfigChange={next => keys.setDraft(next.apiKey)}
      modelDiscovery={noDiscovery} connectionTest={noTest} onTestConnection={noConnectionTest} showMaxTokensField={false} deferMissingFeedback
      apiKeyStoredExternally={saved} apiKeyPlaceholder={saved ? t('Saved. Paste a new key to replace it.') : undefined}
      apiKeyFooter={<div className="ai-api-save">
        <button type="submit" disabled={keys.busy || !keys.draft.trim()} data-agent-element="ai-agents-save-key">{keys.busy ? t('Saving…') : t('Save key')}</button>
        {keys.notice && <span role={keys.notice.ok ? 'status' : 'alert'} className={keys.notice.ok ? 'muted' : 'error-notice'}>{t(keys.notice.message)}</span>}
      </div>} />
  </form>;
}

function ModelChoice({ page, shown }: { page: Page; shown: Runtime }) {
  const t = useT();
  const selection = page.selectionFor({ runtime: shown });
  const options = shown.models.map(model => ({ value: model.id, label: model.label }));
  return <>
    {options.length > 0 && <Select label={t('Model')} agentHandle={false} value={selection.model ?? ''}
      onValueChange={({ value }) => page.chooseModel({ runtime: shown, model: value })} options={options} />}
    <div className="ai-agents-actions">
      {page.error && <LoadFailureNotice message={page.error} retryLabel={t('Try again')} retryingLabel={t('Trying again…')} onRetry={() => page.startWith({ runtime: shown })} />}
      <button type="button" className="primary-button" data-agent-element="ai-agents-start-chat" disabled={!page.canStart({ selection })} onClick={() => page.startWith({ runtime: shown })}>{t('Start chat')}</button>
    </div>
  </>;
}
