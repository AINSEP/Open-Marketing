import { z } from "zod";
import { adChoicesResult, parseBoundary } from "@open-marketing/contracts";
import type { CallContext, CallOptions, CapabilityInput, CapabilityOutput, Outcome } from "@open-marketing/contracts";
import { success } from "./schema.ts";
import { search } from "./transport.ts";

const lists = {
  campaign: { resource: "campaign", query: "SELECT campaign.id, campaign.name FROM campaign WHERE campaign.status != 'REMOVED' ORDER BY campaign.name LIMIT 101" },
  audience: { resource: "userList", query: "SELECT user_list.id, user_list.name FROM user_list ORDER BY user_list.name LIMIT 101" },
} as const;
const rowSchema = z.object({ id: z.string().regex(/^[1-9][0-9]{0,18}$/), name: z.string().max(5000).optional() });

/** Names of the bound account's campaigns or audiences: one search, at most 100 returned. Read-only. */
export async function readChoices(required: { dependencies: Parameters<typeof search>[0]["dependencies"]; context: CallContext; input: CapabilityInput<"ad.choices.list.v1"> },
  optional?: CallOptions): Promise<Outcome<CapabilityOutput<"ad.choices.list.v1">>> {
  const list = lists[required.input.kind];
  const found = await search({ dependencies: required.dependencies, context: required.context, query: list.query }, optional);
  if (!found.ok) return found;
  const rows = parseBoundary({ schema: z.array(rowSchema).max(101), input: found.value.rows.map(row => row[list.resource]) });
  if (!rows.ok) return rows;
  return success({ value: adChoicesResult({ rows: rows.value, hasMore: !found.value.complete }) });
}
