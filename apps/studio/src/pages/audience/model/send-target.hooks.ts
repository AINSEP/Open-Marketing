/** Where a segment is sent: connection, account and audience, chosen by name. The only bound account is prefilled. */
import { useState } from 'react';
import { useAccountLink } from '../../../shared/integrations/account-link.hooks.js';
import { useAccountCheck, useAdChoices } from '../../../shared/integrations/ad-choices.hooks.js';
import { useAdConnections, type AdConnection } from '../../../shared/integrations/ad-connections.hooks.js';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';

export function useSendTarget(required: { api: StudioApiPort; runtime: StudioRuntime }) {
  const ads = useAdConnections(required);
  const [chosen, setChosen] = useState<AdConnection | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const target = chosen ?? (ads.connections.length === 1 ? ads.connections[0]! : null);
  const known = ads.account && ads.account.connectionId === target?.connectionId ? ads.account : null;
  const accountId = typed ?? known?.accountId ?? '';
  const [audienceId, setAudience] = useState('');
  const connection = target && { pluginId: target.pluginId, connectionId: target.connectionId };
  const accounts = useAdChoices({ ...required, query: connection && { ...connection, accountId: null, kind: 'account' } });
  const accountCheck = useAccountCheck({ ...required, connection, accounts, accountId });
  const accountLink = useAccountLink({ ...required, connection, accounts, accountCheck, accountId });
  const audiences = useAdChoices({ ...required, query: connection && accountId ? { ...connection, accountId, kind: 'audience' } : null });
  function chooseConnection({ value }: { value: string }) {
    const next = ads.connections.find(row => row.connectionId === value);
    if (!next) return;
    setChosen(next); setTyped(null); setAudience('');
  }
  /** An audience belongs to one account, so another account starts without one. */
  function changeAccount({ value }: { value: string }) {
    setTyped(value);
    if (accountId && value !== accountId) setAudience('');
  }
  const changeAudience = ({ value }: { value: string }) => setAudience(value);
  return { ...ads, target, accountId, accountName: known && known.accountId === accountId ? known.label : '', accounts, accountCheck, accountLink, audienceId, audiences,
    chooseConnection, changeAccount, changeAudience };
}
