import { studioBrowserNavigation } from '../../../shared/navigation/browser-route.js';
import type { StudioRow } from '../../../shared/api/index.js';
import { campaignEditHref, campaignHref } from './CampaignDetail.rules.js';

/** The list card's View and Edit buttons use Studio navigation, so the discard guard and back button keep working. */
export function useCampaignCardActions({ row }: { row: StudioRow }) {
  function view() { studioBrowserNavigation({ host: window }).navigate({ route: campaignHref(row) }); }
  function edit() { studioBrowserNavigation({ host: window }).navigate({ route: campaignEditHref(row) }); }
  return { view, edit, editable: !row.deploymentOperationId && row.revision !== undefined };
}
