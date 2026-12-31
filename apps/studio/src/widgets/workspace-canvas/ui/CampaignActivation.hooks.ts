import { useEffect, useRef, useState } from 'react';
import { campaignActivationName, type ConfirmationCard } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';

export type CampaignActivationProps = { api: StudioApiPort; runtime: StudioRuntime; campaignId: string; deploymentOperationId: string };

/** Request the shared catalog card once and retain its operation ID for the existing outcome reads. */
export function useCampaignActivation(required: CampaignActivationProps) {
  const { api, runtime, campaignId, deploymentOperationId } = required;
  const [card, setCard] = useState<ConfirmationCard | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [operationId, setOperationId] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), [api, runtime, deploymentOperationId]);
  async function review() {
    if (active.current || operationId || !api.tool) return;
    const controller = runtime.abort();
    active.current = controller;
    setBusy(true);
    setError('');
    const id = runtime.ids.next({});
    try {
      const call = { name: campaignActivationName, operationId: id, input: { campaignId, deploymentOperationId } };
      const result = await api.tool({ call, signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!result.ok) { setError(result.error.message); return; }
      setOperationId(id);
      if (result.value.status !== 'pending' || !result.value.cardId) return;
      const found = await api.approvalCard?.({ cardId: result.value.cardId, signal: controller.signal });
      if (!controller.signal.aborted && found?.ok && found.value.operationId === id) setCard(found.value);
    } catch { /* Keep the operation ID so the owner can recover the pending review. */ if (!controller.signal.aborted) setOperationId(id); }
    finally { active.current = null; if (!controller.signal.aborted) setBusy(false); }
  }
  return { card, error, busy, operationId, review };
}
