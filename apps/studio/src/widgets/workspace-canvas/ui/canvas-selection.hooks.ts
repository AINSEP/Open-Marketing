import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { idSchema } from '@open-marketing/contracts';
import { useHashSelection } from '../../../shared/ui/hash-selection.hooks.js';
import type { StudioRow } from '../../../shared/api/index.js';
import { useProjectionRevision } from '../../../shared/api/projections.js';
import type { WorkspaceCanvasProps } from './WorkspaceCanvas.hooks.js';

type CampaignCanvas = Pick<WorkspaceCanvasProps, 'target' | 'snapshot' | 'api' | 'runtime'>;

export function useCampaignSelection({ target, snapshot, rows, api, runtime }: CampaignCanvas & {
  rows: readonly StudioRow[];
}) {
  const requested = useHashSelection({ page: 'campaigns', key: 'campaign' });
  const editRequested = useHashSelection({ page: 'campaigns', key: 'edit' }) === '1';
  const campaignId = target === 'campaigns' ? idSchema.safeParse(requested).data : undefined;
  const live = target === 'campaigns' && snapshot.mode === 'connected' ? api.campaigns : undefined;
  const revision = useProjectionRevision({ revisions: api.projections, projection: 'campaigns' });
  const [localRevision, setLocalRevision] = useState(0);
  const read = { live, runtime, revision: revision + localRevision };
  const currentRows = useCampaignRows(read) ?? rows;
  const direct = useCampaignRecord({ ...read, id: campaignId });
  const selected = live ? direct?.row : currentRows.find(row => row.id === campaignId);
  const selectedId = selected?.id;
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!selectedId) return;
    const frame = window.requestAnimationFrame(() => ref.current?.focus({ preventScroll: true }));
    return () => window.cancelAnimationFrame(frame);
  }, [selectedId]);
  return { selected, ref, rows: currentRows, hasSelection: target === 'campaigns' && requested !== null, edit: editRequested,
    loading: !!(campaignId && live && !direct), refresh: () => setLocalRevision(value => value + 1) };
}

type CampaignRead = { live?: CampaignCanvas['api']['campaigns']; runtime: CampaignCanvas['runtime']; revision: number };

function useCampaignRows({ live, runtime, revision }: CampaignRead) {
  const [loaded, setLoaded] = useState<{ live: NonNullable<CampaignRead['live']>; rows: readonly StudioRow[] }>();
  useEffect(() => {
    if (!live) { setLoaded(undefined); return; }
    const controller = runtime.abort();
    void live.list({ signal: controller.signal }).then(result => {
      if (!controller.signal.aborted && result.ok) setLoaded({ live, rows: result.value });
    });
    return () => controller.abort();
  }, [live, runtime, revision]);
  return loaded?.live === live ? loaded?.rows : undefined;
}

/** An exact entity may be older than the bounded list. Never select a different or missing row. */
function useCampaignRecord({ live, runtime, revision, id }: CampaignRead & { id?: string }) {
  const [record, setRecord] = useState<{ live: CampaignRead['live']; id: string; row?: StudioRow }>();
  useEffect(() => {
    if (!live || !id) return;
    const controller = runtime.abort();
    void live.get({ id, signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setRecord({ live, id, row: result.ok ? result.value : undefined });
    }).catch(() => { /* A failed read clears only the currently requested selection. */ if (!controller.signal.aborted) setRecord({ live, id }); });
    return () => controller.abort();
  }, [live, runtime, revision, id]);
  return record?.live === live && record?.id === id ? record : undefined;
}

/** The published library renders its lightbox internally. Activate its own preview control when ready. */
export function useMediaSelection({ root }: { root: RefObject<HTMLElement | null> }) {
  const item = useHashSelection({ page: 'media-library', key: 'item' });
  const tab = useHashSelection({ page: 'media-library', key: 'tab' });
  useEffect(() => {
    const host = root.current;
    if (!host || !item || tab !== 'library') return;
    const open = () => {
      const cards = host.querySelectorAll<HTMLElement>('[role="tabpanel"]:not([hidden]) [data-jini-part="media.card"]');
      const card = Array.from(cards).find(node => node.dataset.mediaId === item);
      return card?.querySelector<HTMLButtonElement>('button[data-jini-part="media.preview"]');
    };
    const button = open();
    if (button) { button.click(); return; }
    const observer = new MutationObserver(() => {
      const preview = open();
      if (!preview) return;
      observer.disconnect();
      preview.click();
    });
    observer.observe(host, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [root, item, tab]);
}

