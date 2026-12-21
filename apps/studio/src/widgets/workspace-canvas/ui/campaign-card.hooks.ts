import type { StudioRow } from '../../../shared/api/index.js';
import { campaignEditHref, campaignHref } from './CampaignDetail.rules.js';
import { goToRoute } from '../../../shared/navigation/route-location.js';

/** The list card's View and Edit buttons route through the hash, so the discard guard and back button keep working. */
export function useCampaignCardActions({ row }: { row: StudioRow }) {
  function view() { goToRoute({ route: campaignHref(row) }); }
  function edit() { goToRoute({ route: campaignEditHref(row) }); }
  return { view, edit, editable: !row.deploymentOperationId && row.revision !== undefined };
}
