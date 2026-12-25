import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { confirmationCardSchema, idSchema, type ConfirmationCard, type IntegrationSummary } from '@open-marketing/contracts';
import { z } from 'zod';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { credentialSetupHref } from '../../../shared/navigation/credential-setup.js';

export type NeedsYouProps = { api: StudioApiPort; runtime: StudioRuntime; revision: number };
const approvalPage = z.object({ items: z.array(confirmationCardSchema).max(100), cursor: idSchema.nullable() });
type ApprovalPage = z.infer<typeof approvalPage>;
type ConnectionPage = { items: IntegrationSummary[]; cursor: string | null };

async function listApprovals({ api, runtime, cursor, signal }: NeedsYouProps & { cursor?: string; signal: AbortSignal }): Promise<ApprovalPage | null> {
  if (!api.approvalCard || !api.tool) return { items: [], cursor: null };
  const result = await api.tool({ call: { name: 'om_approvals_list', operationId: runtime.ids.next({}),
    input: cursor ? { limit: 100, cursor } : { limit: 100 } }, signal });
  if (!result.ok || result.value.status !== 'completed') return null;
  return approvalPage.safeParse(result.value.output).data ?? null;
}

async function listReconnects({ api, cursor, signal }: NeedsYouProps & { cursor?: string; signal: AbortSignal }): Promise<ConnectionPage | null> {
  if (!api.addons) return { items: [], cursor: null };
  const result = await api.addons.integrations({ query: { limit: 100, cursor }, signal });
  return result.ok ? { items: result.value.items.filter(row => row.status === 'reconnect_required'), cursor: result.value.cursor } : null;
}

function pending({ card, now }: { card: ConfirmationCard; now: number }): boolean {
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
    if (api.approvalCard || api.addons) void load({ signal: controller.signal, mode: 'both' });
    return () => controller.abort();
  }, [api, runtime, revision, reload]);

  async function load(input: { signal: AbortSignal; mode: 'both' | 'approvals' | 'connections'; cursor?: string }) {
    if (locking.current) return;
    locking.current = true;
    setBusy(true);
    setStatus('');
    const [cards, reconnects] = await Promise.all([
      input.mode === 'connections' ? undefined : listApprovals({ ...host, ...input }).catch(() => null),
      input.mode === 'approvals' ? undefined : listReconnects({ ...host, ...input }).catch(() => null),
    ]);
    if (input.signal.aborted) return;
    locking.current = false;
    setBusy(false);
    if (cards) setApprovals(cards);
    if (reconnects) setConnections(reconnects);
    if (cards === null || reconnects === null) setStatus('Could not load some items that need you.');
  }

  async function openCard({ cardId }: { cardId: string }) {
    const signal = active.current?.signal;
    if (!api.approvalCard || !signal || locking.current) return;
    locking.current = true;
    setBusy(true);
    const result = await api.approvalCard({ cardId, signal }).catch(() => undefined);
    if (signal.aborted) return;
    locking.current = false;
    setBusy(false);
    if (result?.ok && result.value.cardId === cardId && pending({ card: result.value, now: runtime.clock.now({}) })) {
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
function usePendingCards({ items, runtime }: { items: ConfirmationCard[]; runtime: StudioRuntime }) {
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
