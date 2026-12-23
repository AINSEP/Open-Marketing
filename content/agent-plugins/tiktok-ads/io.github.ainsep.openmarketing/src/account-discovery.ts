import { z } from "zod";
import { accountDiscoveryInputSchema, accountDiscoveryResult, discoveryConfiguration, parseBoundary } from "@open-marketing/contracts";
import type { AccountDiscovery, CallOptions, Outcome, PluginCapabilityDependencies, PluginConfiguration, PluginConnectionConfiguration, PluginToolInvocation } from "@open-marketing/contracts";
import { decodeTikTokRead, encodeTikTokCommand, failure } from "./commands.js";
import { requestTikTokRead } from "./transport.js";

/** No account is bound yet, so the host's credential lookup takes a null account. */
type DiscoveryDependencies = PluginCapabilityDependencies<PluginConfiguration | PluginConnectionConfiguration>;

const command = { kind: "get-advertiser" as const };
const advertiser = z.object({ data: z.object({ list: z.array(z.object({ advertiser_id: z.string(), name: z.string().optional(), advertiser_name: z.string().optional() })).length(1) }) });

/** TikTok lists advertisers only with the developer app's secret, which a pasted token does not carry.
 * So the person names the advertiser, and one advertiser read proves this token can use it.
 * @example discoverAccounts({ dependencies, call })
 */
export async function discoverAccounts(required: { dependencies: DiscoveryDependencies; call: PluginToolInvocation }, optional: CallOptions = {}): Promise<Outcome<AccountDiscovery>> {
  const { dependencies, call } = required;
  const input = parseBoundary({ schema: accountDiscoveryInputSchema, input: call.input });
  if (!input.ok) return input;
  const configuration = discoveryConfiguration({ configuration: dependencies.configuration, call });
  if (!configuration.ok) return configuration;
  const { accountId } = input.value;
  if (accountId === undefined) return failure({ code: "invalid_input", message: "TikTok doesn't let Open Marketing list your advertisers. Enter the advertiser ID from TikTok Ads Manager." });
  const encoded = encodeTikTokCommand({ input: command, accountId });
  if (!encoded.ok) return encoded;
  if (encoded.value.method !== "GET") return failure({ code: "protocol_mismatch", message: "Expected advertiser GET" });
  // The host hands out a credential only for the account already bound, which is none yet.
  const { connectionId, accountId: bound } = configuration.value;
  const credential = await dependencies.credentials.access({ connectionId, accountId: bound }, optional);
  if (!credential.ok) return credential;
  const response = await requestTikTokRead({ fetch: dependencies.fetch, wire: encoded.value, token: credential.value.accessToken }, optional);
  if (!response.ok) return response;
  return advertiserResult({ response: response.value, accountId });
}

function advertiserResult(required: { response: unknown; accountId: string }): Outcome<AccountDiscovery> {
  const { response, accountId } = required;
  const decoded = decodeTikTokRead({ input: response, command, accountId });
  if (!decoded.ok) return decoded;
  const parsed = advertiser.safeParse(decoded.value);
  if (!parsed.success) return failure({ code: "protocol_mismatch", message: "Invalid advertiser metadata" });
  const [row] = parsed.data.data.list;
  return { ok: true, value: accountDiscoveryResult({ rows: [{ id: row.advertiser_id, name: row.name ?? row.advertiser_name }], hasMore: false }) };
}
