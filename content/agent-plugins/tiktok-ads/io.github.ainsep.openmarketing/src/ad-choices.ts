import { z } from "zod";
import { adChoicesResult } from "@open-marketing/contracts";
import type { CapabilityOutput, Outcome } from "@open-marketing/contracts";
import { failure } from "./commands.js";

const campaigns = z.object({ data: z.object({ list: z.array(z.object({ campaign_id: z.string(), campaign_name: z.string() })).max(100), page_info: z.object({ total_page: z.number().int() }) }) });

/** Campaign names from one decoded campaign/get/ page. O(rows). */
export function campaignChoices(required: { decoded: unknown }): Outcome<CapabilityOutput<"ad.choices.list.v1">> {
  const parsed = campaigns.safeParse(required.decoded);
  if (!parsed.success) return failure({ code: "protocol_mismatch", message: "Invalid TikTok campaigns" });
  const { list, page_info } = parsed.data.data;
  return { ok: true, value: adChoicesResult({ rows: list.map(row => ({ id: row.campaign_id, name: row.campaign_name })), hasMore: page_info.total_page > 1 }) };
}
