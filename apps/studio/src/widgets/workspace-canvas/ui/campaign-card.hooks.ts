import type { StudioRow } from '../../../shared/api/index.js';
import { campaignEditHref, campaignHref } from './CampaignDetail.rules.js';

/** The list card's View and Edit buttons route through the hash, so the discard guard and back button keep working. */
export function useCampaignCardActions({ row }: { row: StudioRow }) {
  function view() { window.location.hash = campaignHref(row); }
  function edit() { window.location.hash = campaignEditHref(row); }
  return { view, edit, editable: !row.deploymentOperationId && row.revision !== undefined };
}
