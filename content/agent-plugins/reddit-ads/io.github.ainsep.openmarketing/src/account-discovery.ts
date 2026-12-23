import { z } from "zod";
import { accountDiscoveryInputSchema, accountDiscoveryResult, discoveryConfiguration, parseBoundary } from "@open-marketing/contracts";
import type { AccountDiscovery, CallOptions, Outcome, PluginCapabilityDependencies, PluginConfiguration, PluginConnectionConfiguration, PluginToolInvocation } from "@open-marketing/contracts";
import { accountIdSchema } from "./commands.js";
import { requestCapability } from "./transport.js";

/** No account is bound yet, so the host's credential lookup takes a null account. */
type DiscoveryDependencies = PluginCapabilityDependencies<PluginConfiguration | PluginConnectionConfiguration>;

const account = z.object({ data: z.object({ id: accountIdSchema, name: z.string().nullish().transform(name => name ?? undefined) }) });
const failure = (required: { code: "invalid_input" | "protocol_mismatch"; message: string }): Outcome<never> => ({ ok: false, error: { ...required, retryable: false } });

/** Reddit's account list schema is unverified, so the person names the account
 * and one account read proves this token can use it.
 * @example discoverAccounts({ dependencies, call })
 */
export async function discoverAccounts(required: { dependencies: DiscoveryDependencies; call: PluginToolInvocation }, optional: CallOptions = {}): Promise<Outcome<AccountDiscovery>> {
  const { dependencies, call } = required;
  const input = parseBoundary({ schema: accountDiscoveryInputSchema, input: call.input });
  if (!input.ok) return input;
  const configuration = discoveryConfiguration({ configuration: dependencies.configuration, call });
  if (!configuration.ok) return configuration;
  const accountId = accountIdSchema.safeParse(input.value.accountId);
  if (!accountId.success) return failure({ code: "invalid_input", message: "Enter the ad account ID shown in Reddit Ads Manager." });
  const request = { method: "GET" as const, url: "https://ads-api.reddit.com/api/v3/ad_accounts/" + accountId.data };
  // The host hands out a credential only for the account already bound, which is none yet.
  const { connectionId, accountId: bound } = configuration.value;
  const credentials: PluginCapabilityDependencies["credentials"] = { access: (_input, options) => dependencies.credentials.access({ connectionId, accountId: bound }, options) };
  const named = { ...dependencies, credentials, configuration: { ...configuration.value, accountId: accountId.data } };
  const response = await requestCapability({ dependencies: named, context: call.context, request }, optional);
  if (!response.ok) return response;
  const parsed = account.safeParse(response.value);
  if (!parsed.success || parsed.data.data.id !== accountId.data) return failure({ code: "protocol_mismatch", message: "Invalid Reddit ad account" });
  return { ok: true, value: accountDiscoveryResult({ rows: [parsed.data.data], hasMore: false }) };
}
