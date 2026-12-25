import { useEffect, useRef, useState, type MouseEvent } from 'react';
import type { ConfirmationCard, IntegrationSummary } from '@open-marketing/contracts';
import type { ApprovalQueueItem } from '../../../shared/api/types.js';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { credentialSetupHref } from '../../../shared/navigation/credential-setup.js';

export type NeedsYouProps = { api: StudioApiPort; runtime: StudioRuntime; revision: number; onQueueFailure?: (required: { failed: boolean }) => void };
type ApprovalPage = { items: ApprovalQueueItem[]; cursor: string | null };
type ConnectionPage = { items: IntegrationSummary[]; cursor: string | null };

async function listApprovals({ api, cursor, signal }: NeedsYouProps & { cursor?: string; signal: AbortSignal }): Promise<ApprovalPage | null> {
  if (!api.approvalCard || !api.approvalQueue) return { items: [], cursor: null };
  const result = await api.approvalQueue({ cursor, signal });
  return result.ok ? result.value : null;
}

async function listReconnects({ api, cursor, signal }: NeedsYouProps & { cursor?: string; signal: AbortSignal }): Promise<ConnectionPage | null> {
  if (!api.addons) return { items: [], cursor: null };
  const result = await api.addons.integrations({ query: { limit: 100, cursor }, signal });
  return result.ok ? { items: result.value.items.filter(row => row.status === 'reconnect_required'), cursor: result.value.cursor } : null;
}

function pending({ card, now }: { card: ApprovalQueueItem; now: number }): boolean {
  return !card.decision && card.expiresAt > now;
}

export function useNeedsYou(host: NeedsYouProps) {
  const { api, runtime, revision } = host;
  const [approvals, setApprovals] = useState<ApprovalPage>({ items: [], cursor: null });
  const [connections, setConnections] = useState<ConnectionPage>({ items: [], cursor: null });
  const [opened, setOpened] = useState<ConfirmationCard>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [reload, setReload] = useState(0);
  const active = useRef<AbortController | null>(null);
  const locking = useRef(false);

  useEffect(() => {
    const controller = runtime.abort();
    active.current = controller;
    locking.current = false;
    setBusy(false);
    setOpened(undefined);
    setApprovals({ items: [], cursor: null });
    setConnections({ items: [], cursor: null });
    setStatus('');
    if (api.approvalQueue || api.addons) void load({ signal: controller.signal, mode: 'both' });
    return () => controller.abort();
  }, [api, runtime, revision, reload]);

  async function load(input: { signal: AbortSignal; mode: 'both' | 'approvals' | 'connections'; cursor?: string }) {
    if (locking.current) return;
    locking.current = true;
    setBusy(true);
    setStatus('');
    const [cards, reconnects] = await Promise.all([
      input.mode === 'connections' ? undefined : listApprovals({ ...host, ...input }).catch(() => { /* Report a partial load failure and retain any prior page. */ return null; }),
      input.mode === 'approvals' ? undefined : listReconnects({ ...host, ...input }).catch(() => { /* Report a partial load failure and retain any prior page. */ return null; }),
    ]);
    if (input.signal.aborted) return;
    locking.current = false;
    setBusy(false);
    if (cards !== undefined) host.onQueueFailure?.({ failed: cards === null });
    if (cards) setApprovals(cards);
    if (reconnects) setConnections(reconnects);
    if (cards === null || reconnects === null) setStatus('Could not load some items that need you.');
  }

  async function openCard({ cardId }: { cardId: string }) {
    const signal = active.current?.signal;
    if (!api.approvalCard || !signal || locking.current) return;
    locking.current = true;
    setBusy(true);
    setStatus('');
    const result = await api.approvalCard({ cardId, signal }).catch(() => { /* Show the same retryable status as an unavailable card. */ return undefined; });
    if (signal.aborted) return;
    locking.current = false;
    setBusy(false);
    if (!result?.ok || result.value.cardId !== cardId) {
      setStatus('Could not load some items that need you.');
      return;
    }
    if (pending({ card: result.value, now: runtime.clock.now({}) })) {
      setOpened(result.value);
      return;
    }
    setReload(value => value + 1);
  }

  const cards = usePendingCards({ items: approvals.items, runtime });
  const reconnects = [...new Map(connections.items.map(row => [row.connectionId, row])).values()].map(row => ({
    ...row, href: credentialSetupHref({ pluginId: row.pluginId }),
  }));
  function more({ mode, cursor }: { mode: 'approvals' | 'connections'; cursor: string | null }) {
    const signal = active.current?.signal;
    if (signal && cursor) void load({ signal, mode, cursor });
  }

  return { busy, status, cards, reconnects, opened: cards.some(card => card.cardId === opened?.cardId) ? opened : undefined, hasMoreApprovals: approvals.cursor !== null, hasMoreConnections: connections.cursor !== null,
    open(event: MouseEvent<HTMLButtonElement>) { void openCard({ cardId: event.currentTarget.value }); },
    close: () => setOpened(undefined),
    decided: ({ recorded }: { recorded: boolean }) => { if (recorded) setReload(value => value + 1); },
    moreApprovals: () => more({ mode: 'approvals', cursor: approvals.cursor }),
    moreConnections: () => more({ mode: 'connections', cursor: connections.cursor }),
  };
}

/** The next visible card deadline triggers a local redraw without polling the server. */
function usePendingCards({ items, runtime }: { items: ApprovalQueueItem[]; runtime: StudioRuntime }) {
  const [, tick] = useState(0);
  const now = runtime.clock.now({});
  const cards = [...new Map(items.filter(card => pending({ card, now })).map(card => [card.cardId, card])).values()];
  const nextExpiry = Math.min(...cards.map(card => card.expiresAt));
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const handle = runtime.timers.schedule({ delayMs: Math.max(0, nextExpiry - runtime.clock.now({})),
      callback: () => tick(previous => previous + 1) });
    return () => runtime.timers.cancel({ handle });
  }, [runtime, nextExpiry]);
  return cards;
}
