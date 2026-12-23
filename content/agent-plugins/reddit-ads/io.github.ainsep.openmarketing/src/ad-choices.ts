import { z } from "zod";
import { adChoicesResult } from "@open-marketing/contracts";
import type { CapabilityOutput, Outcome } from "@open-marketing/contracts";
import type { RedditWireRequest } from "./commands.js";

const campaigns = z.object({ data: z.array(z.object({ id: z.string().regex(/^[A-Za-z0-9_]{1,128}$/), name: z.string().nullish().transform(name => name ?? undefined) })).max(100), pagination: z.object({ next_url: z.string().nullish() }).nullish() });

/** The first page of the account's campaigns. */
export function campaignChoicesRequest(required: { accountId: string }): RedditWireRequest {
  return { method: "GET", url: `https://ads-api.reddit.com/api/v3/ad_accounts/${required.accountId}/campaigns?page.size=100` };
}

/** Campaign names from that page; the continuation link is only reported, never followed. O(rows). */
export function campaignChoices(required: { body: unknown }): Outcome<CapabilityOutput<"ad.choices.list.v1">> {
  const parsed = campaigns.safeParse(required.body);
  if (!parsed.success) return { ok: false, error: { code: "protocol_mismatch", message: "Invalid Reddit campaign list", retryable: false } };
  const { data, pagination } = parsed.data;
  return { ok: true, value: adChoicesResult({ rows: data, hasMore: Boolean(pagination?.next_url) }) };
}
