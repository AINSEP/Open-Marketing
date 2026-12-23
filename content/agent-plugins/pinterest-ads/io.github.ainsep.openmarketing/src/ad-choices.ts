import { z } from "zod";
import { adChoicesResult } from "@open-marketing/contracts";
import type { CapabilityOutput, Outcome } from "@open-marketing/contracts";
import { failure } from "./ports.js";
import type { PinterestWireRequest } from "./ports.js";

const campaigns = z.object({ items: z.array(z.object({ id: z.string().regex(/^\d{1,18}$/), name: z.string().nullish().transform(name => name ?? undefined) })).max(100), bookmark: z.string().nullish() });

/** One page of the account's active and paused campaigns, the provider's default statuses. */
export function campaignChoicesRequest(required: { accountId: string }): PinterestWireRequest {
  return { method: "GET", url: `https://api.pinterest.com/v5/ad_accounts/${required.accountId}/campaigns?page_size=100` };
}

/** Campaign names from that page. O(rows). */
export function campaignChoices(required: { body: unknown }): Outcome<CapabilityOutput<"ad.choices.list.v1">> {
  const parsed = campaigns.safeParse(required.body);
  if (!parsed.success) return failure({ code: "protocol_mismatch" });
  const { items, bookmark } = parsed.data;
  return { ok: true, value: adChoicesResult({ rows: items, hasMore: Boolean(bookmark) }) };
}
