/** Where a segment is sent: a connection chosen by name, and its account, prefilled when there is exactly one. */
import { useState } from 'react';
import type { ChangeEvent } from 'react';
import { useAdConnections, type AdConnection } from '../../../shared/integrations/ad-connections.hooks.js';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';

export function useSendTarget(required: { api: StudioApiPort; runtime: StudioRuntime }) {
  const ads = useAdConnections(required);
  const [chosen, setChosen] = useState<AdConnection | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const target = chosen ?? (ads.connections.length === 1 ? ads.connections[0]! : null);
  const known = ads.account && ads.account.connectionId === target?.connectionId ? ads.account : null;
  const accountId = typed ?? known?.accountId ?? '';
  function chooseConnection({ value }: { value: string }) {
    const next = ads.connections.find(row => row.connectionId === value);
    if (!next) return;
    setChosen(next); setTyped(null);
  }
  const changeAccount = (event: ChangeEvent<HTMLInputElement>) => setTyped(event.target.value);
  return { ...ads, target, accountId, accountName: known && known.accountId === accountId ? known.label : '', chooseConnection, changeAccount };
}
