import { useI18n } from '@jini-ai/ui';
import type { StudioApiPort } from '../../../shared/api/index.js';
import { useConnectorGrants } from './connector-grants.hooks.js';

export function ConnectorGrantsPanel({ grants }: { grants: NonNullable<StudioApiPort['connectorGrants']> }) {
  const { t, locale } = useI18n();
  const { rows, refresh, busy, error } = useConnectorGrants({ grants, locale });
  return <section aria-label={t('Connector grants')} aria-busy={busy}>
    <button type="button" onClick={refresh} disabled={busy}>{t('Refresh grants')}</button>
    {error && <p role="alert">{t('Approval unavailable. Refresh grants to check again.')}</p>}
    {!busy && !error && rows.length === 0 && <p>{t('No active connector grants.')}</p>}
    <ul>{rows.map(renderGrant)}</ul>
  </section>;
}

function renderGrant(row: ReturnType<typeof useConnectorGrants>['rows'][number]) {
  return <ConnectorGrantRow key={row.operationId} row={row} />;
}

function ConnectorGrantRow({ row }: { row: ReturnType<typeof useConnectorGrants>['rows'][number] }) {
  const { t } = useI18n();
  return <li>
    <strong>{row.connector}</strong> · {row.tool} · {t(row.choice === 'always_allow' ? 'Always allow' : 'Allow for this chat')} · {row.expires}
    {' '}<button type="button" onClick={row.revoke} disabled={row.disabled} aria-label={t('Revoke {id}', { id: row.tool })}>{t('Revoke')}</button>
  </li>;
}
