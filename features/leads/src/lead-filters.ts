import type { z } from "zod";
import type { CampaignKey } from "@open-marketing/contracts";
import type { Lead, listSchema } from "./schemas.js";

export function matchesCampaign({ lead, campaign }: { lead: Lead; campaign?: CampaignKey }): boolean {
  if (!campaign) return true;
  const actual = lead.attribution.campaign;
  return !lead.erased && lead.stage !== "spam" && actual !== null && campaign.pluginId === actual.pluginId
    && campaign.accountId === actual.accountId && campaign.vendorCampaignId === actual.vendorCampaignId;
}
export function matchesInbox({ lead, query }: { lead: Lead; query: z.infer<typeof listSchema>["query"] }): boolean {
  if (lead.leadId <= (query.page.cursor ?? "")) return false;
  if (query.stage && lead.stage !== query.stage) return false;
  if (query.tag && !lead.tags?.includes(query.tag)) return false;
  if (query.leadId && lead.leadId !== query.leadId) return false;
  if (query.source && lead.manual?.source !== query.source) return false;
  return !query.createdAt || (lead.createdAt >= query.createdAt.start && lead.createdAt < query.createdAt.end);
}
