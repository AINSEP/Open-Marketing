import { z } from "zod";
import { accountDiscoveryInputSchema, accountDiscoveryResult, discoveryConfiguration, epochSchema, parseBoundary } from "@open-marketing/contracts";
import type { AccountDiscovery, CallOptions, Outcome, PluginCapabilityDependencies, PluginConfiguration, PluginConnectionConfiguration, PluginToolInvocation } from "@open-marketing/contracts";
import { failure } from "./ports.js";
import { requestPinterest } from "./transport.js";

/** No account is bound yet, so the host's credential lookup takes a null account. */
type DiscoveryDependencies = PluginCapabilityDependencies<PluginConfiguration | PluginConnectionConfiguration>;

const credentialSchema = z.object({ accessToken: z.string().min(1).max(4096).regex(/^[\x21-\x7e]+$/), expiresAt: epochSchema.optional() });
const accounts = z.object({ items: z.array(z.object({ id: z.string().regex(/^\d{1,18}$/), name: z.string().nullish().transform(name => name ?? undefined) })).max(100), bookmark: z.string().nullish() });

/** One account list before any account is linked, with the same ads:read permission as list_accounts.
 * @example discoverAccounts({ dependencies, call })
 */
export async function discoverAccounts(required: { dependencies: DiscoveryDependencies; call: PluginToolInvocation }, optional: CallOptions = {}): Promise<Outcome<AccountDiscovery>> {
  const { dependencies, call } = required;
  const input = parseBoundary({ schema: accountDiscoveryInputSchema, input: call.input });
  if (!input.ok) return input;
  const configuration = discoveryConfiguration({ configuration: dependencies.configuration, call });
  if (!configuration.ok) return configuration;
  const { connectionId, accountId } = configuration.value;
  const access = await dependencies.credentials.access({ connectionId, accountId }, optional);
  if (!access.ok) return access;
  const credential = credentialSchema.safeParse(access.value);
  if (!credential.success) return failure({ code: "protocol_mismatch" });
  const ids = { correlationId: call.context.correlationId, traceId: call.context.traceId, runId: "runId" in call.context ? call.context.runId : undefined };
  const response = await requestPinterest({ dependencies, context: ids, request: { method: "GET", url: "https://api.pinterest.com/v5/ad_accounts?page_size=100" }, credential: credential.data, expectedStatus: 200 }, optional);
  if (!response.ok) return response;
  const parsed = accounts.safeParse(response.value.body);
  if (!parsed.success) return failure({ code: "protocol_mismatch" });
  const { items, bookmark } = parsed.data;
  return { ok: true, value: accountDiscoveryResult({ rows: items, hasMore: Boolean(bookmark) }, input.value) };
}
