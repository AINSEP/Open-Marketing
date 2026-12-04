import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { useHashSelection } from '../../../shared/navigation/hash-selection.hooks.js';
import type { StudioRow } from '../../../shared/api/index.js';
import type { WorkspaceCanvasProps } from './WorkspaceCanvas.hooks.js';

export function useCampaignSelection({ target, snapshot, rows }: Pick<WorkspaceCanvasProps, 'target' | 'snapshot'> & {
  rows: readonly StudioRow[];
}) {
  const campaignId = useHashSelection({ page: 'campaigns', key: 'campaign' });
  const selected = target === 'campaigns' && campaignId ?
    snapshot.rows.workspaces?.find(row => row.id === campaignId) ?? snapshot.rows.campaigns?.find(row => row.id === campaignId) : undefined;
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!selected) return;
    const frame = window.requestAnimationFrame(() => {
      ref.current?.scrollIntoView?.({ block: 'nearest' });
      ref.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [selected]);
  return { selected, ref, rows: selected ? rows.filter(row => row.id !== selected.id) : rows };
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

