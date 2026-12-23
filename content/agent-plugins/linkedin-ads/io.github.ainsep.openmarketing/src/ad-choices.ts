import { z } from "zod";
import { adChoicesResult } from "@open-marketing/contracts";
import type { CapabilityOutput, Outcome } from "@open-marketing/contracts";
import { failure } from "./transport.js";
import type { LinkedInWireRequest } from "./ports.js";

const campaigns = z.object({ elements: z.array(z.object({ id: z.union([z.string(), z.number()]).transform(String), name: z.string() })).max(100), metadata: z.object({ nextPageToken: z.string().optional() }).optional() });

/** One page of the account's live, paused, draft and finished campaigns. */
export function campaignChoicesRequest(required: { accountId: string }): LinkedInWireRequest {
  return { url: `https://api.linkedin.com/rest/adAccounts/${required.accountId}/adCampaigns?q=search&pageSize=100&search=(status:(values:List(ACTIVE,PAUSED,DRAFT,COMPLETED)))`, method: "GET", restliMethod: "FINDER" };
}

/** Campaign names from that page. O(rows). */
export function campaignChoices(required: { body: unknown }): Outcome<CapabilityOutput<"ad.choices.list.v1">> {
  const parsed = campaigns.safeParse(required.body);
  if (!parsed.success) return failure({ code: "protocol_mismatch" });
  const { elements, metadata } = parsed.data;
  return { ok: true, value: adChoicesResult({ rows: elements, hasMore: metadata?.nextPageToken !== undefined }) };
}
