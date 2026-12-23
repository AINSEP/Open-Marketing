import '@jini-ai/ui/settings-dialog.css';
import './workspace-language.css';
import { RetryButton } from '../../../shared/ui/RetryButton.js';
import { LanguageTab, useI18n, type LanguageTabProps } from '@jini-ai/ui';
import { OM_LOCALES } from '@open-marketing/contracts';

export interface WorkspaceLanguageProps {
  readonly writable?: boolean;
  readonly saving?: boolean;
  readonly failed?: boolean;
  readonly select?: LanguageTabProps['onSelectLocale'];
  readonly retry?: () => void;
}

export function WorkspaceLanguage(props: WorkspaceLanguageProps) {
  const { locale, t } = useI18n();
  return <>
    <fieldset className="om-workspace-language" disabled={!props.writable || props.saving}>
      <LanguageTab locales={OM_LOCALES} selectedLocale={locale} ariaLabel={t('Language')} agentHandle="settings-language-option"
        onSelectLocale={props.select ?? ignoreSelection} />
    </fieldset>
    {props.saving && <p role="status">{t('Saving…')}</p>}
    {props.failed && <p role="alert">{t('Workspace language unavailable.')}</p>}
    {props.failed && props.retry && <RetryButton onRetry={props.retry} />}
  </>;
}

function ignoreSelection(): void { /* Preview adapters can omit the write port. */ }
