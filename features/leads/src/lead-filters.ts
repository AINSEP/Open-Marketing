import type { z } from "zod";
import type { CampaignKey } from "@open-marketing/contracts";
import type { Lead, listSchema } from "./schemas.js";

export function matchesCampaign({ lead, campaign, adId }: { lead: Lead; campaign?: CampaignKey; adId?: string }): boolean {
  if (adId && (!campaign || lead.attribution.adId !== adId)) return false;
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
  return matchesPerson({ lead, query }) && (!query.createdAt || (lead.createdAt >= query.createdAt.start && lead.createdAt < query.createdAt.end));
}
/** Owner search: one contact's leads, and/or text in the manual name or Source. */
function matchesPerson({ lead, query }: { lead: Lead; query: z.infer<typeof listSchema>["query"] }): boolean {
  if (query.source && lead.manual?.source !== query.source) return false;
  if (query.subjectId && lead.subjectId !== query.subjectId) return false;
  return !query.query || matchesText({ lead, text: query.query });
}

/** SQLite lower() folds ASCII only, so both adapters fold ASCII only. */
function matchesText({ lead, text }: { lead: Lead; text: string }): boolean {
  return asciiFold({ value: (lead.manual?.name ?? "") + " " + (lead.manual?.source ?? "") }).includes(asciiFold({ value: text }));
}
function asciiFold({ value }: { value: string }): string {
  return value.replace(/[A-Z]/g, letter => letter.toLowerCase());
}
