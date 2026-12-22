import { z } from "zod";
import { capabilityCatalog } from "@open-marketing/contracts";
import type { CallOptions, CapabilityInput, CapabilityOutput, Outcome, PluginCapability, PluginConfiguration } from "@open-marketing/contracts";
import { boundedJson, digest, failure, parse } from "./boundary.js";
import { vendorIdSchema } from "./commands.js";
import { boundContext } from "./evidence.js";
import { adsGraphVersion } from "./instagram-fetch.js";
import type { createConfiguredDispatch } from "./instagram-fetch.js";
import type { MetaInstagramDispatch } from "./instagram.js";

const edges = { audience: "customaudiences", campaign: "campaigns" } as const;
/** Meta leaves out a name it does not have, so only the ID is required; a row without a name shows its ID. */
const pageSchema = z.object({
  data: z.array(z.object({ id: vendorIdSchema, name: z.string().max(5000).optional() })).max(100),
  paging: z.object({ next: z.string().min(1).max(8192).optional() }).optional(),
  error: z.never().optional(),
});
type Result = CapabilityOutput<"ad.choices.list.v1">;
type Call = Parameters<PluginCapability<"ad.choices.list.v1">>[0];

/** Names for the audiences and campaigns of the bound ad account. One GET, no paging, nothing is changed.
 * @param required - The existing configured Graph dispatch result.
 * @returns The catalog handler with typed errors and no construction-time I/O.
 * @example createAdChoiceCapabilities({ configured: createConfiguredDispatch(dependencies) })
 */
export function createAdChoiceCapabilities(required: { configured: ReturnType<typeof createConfiguredDispatch> }): { "ad.choices.list.v1": PluginCapability<"ad.choices.list.v1"> } {
  const { configured } = required;
  return { "ad.choices.list.v1": (call, options) => {
    if (!configured.ok) return Promise.resolve(configured);
    return listChoices({ ...configured.value, call }, options);
  } };
}

/** O(rows), at most 100 rows from one request of at most 15 seconds and 1 MiB. */
async function listChoices(required: { configuration: PluginConfiguration; dispatch: MetaInstagramDispatch; call: Call }, optional?: CallOptions): Promise<Outcome<Result>> {
  try {
    const { scope, connectionId, accountId } = required.configuration;
    const context = boundContext({ binding: { scope, connectionId, accountId }, call: required.call });
    if (!context.ok) return context;
    const input = parse({ schema: capabilityCatalog["ad.choices.list.v1"].input, input: required.call.input });
    if (!input.ok) return input;
    if (optional?.signal?.aborted) return failure({ code: "cancelled", message: "Meta list cancelled" });
    const response = await required.dispatch(readRequest({ context: context.value, configuration: required.configuration, input: input.value }), optional);
    if (!response.ok) return response;
    return decode({ response: response.value });
  } catch { return failure({ code: "unavailable", message: "Meta list unavailable" }); }
}

function readRequest(required: { context: Parameters<MetaInstagramDispatch>[0]["context"]; configuration: PluginConfiguration; input: CapabilityInput<"ad.choices.list.v1"> }): Parameters<MetaInstagramDispatch>[0] {
  const { context, configuration, input } = required;
  const { connectionId, accountId } = configuration;
  const argumentsDigest = digest({ value: { capabilityId: "ad.choices.list.v1", input } });
  return { context, connectionId, operationId: context.correlationId,
    effect: { operationId: context.correlationId, connectionId, accountId, effects: ["read"], argumentsDigest, moneyExposure: null, requiredLimit: null },
    request: { method: "GET", endpoint: `https://graph.facebook.com/${adsGraphVersion}/act_${accountId}/${edges[input.kind]}`, parameters: { fields: "id,name", limit: "100" } }, timeoutMs: 15000 };
}

/** A next page is only reported, never followed: the owner can still type an ID that is not listed. */
function decode(required: { response: unknown }): Outcome<Result> {
  const json = boundedJson({ input: required.response, maxBytes: 1048576 });
  if (!json.ok) return json;
  const page = parse({ schema: pageSchema, input: json.value });
  if (!page.ok) return page;
  return { ok: true, value: { items: page.value.data.map(row => ({ id: row.id, label: (row.name || row.id).slice(0, 500) })), hasMore: Boolean(page.value.paging?.next) } };
}
