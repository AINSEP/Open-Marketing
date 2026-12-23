import { z } from "zod";
import { accountDiscoveryInputSchema, accountDiscoveryResult, discoveryConfiguration, parseBoundary } from "@open-marketing/contracts";
import type { AccountDiscovery, CallOptions, Outcome, PluginCapabilityDependencies, PluginConfiguration, PluginConnectionConfiguration, PluginToolInvocation } from "@open-marketing/contracts";
import { failure, linkedInApiVersion, requestLinkedIn } from "./transport.js";

/** No account is bound yet, so the host's credential lookup takes a null account. */
type DiscoveryDependencies = PluginCapabilityDependencies<PluginConfiguration | PluginConnectionConfiguration>;

const accounts = z.object({ elements: z.array(z.object({ id: z.union([z.string(), z.number()]).transform(String), name: z.string().optional() })).max(100), metadata: z.object({ nextPageToken: z.string().optional() }).optional() });

/** One account search before any account is linked, with the same read permission as list_accounts.
 * @example discoverAccounts({ dependencies, call })
 */
export async function discoverAccounts(required: { dependencies: DiscoveryDependencies; call: PluginToolInvocation }, optional: CallOptions = {}): Promise<Outcome<AccountDiscovery>> {
  const { dependencies, call } = required;
  const input = parseBoundary({ schema: accountDiscoveryInputSchema, input: call.input });
  if (!input.ok) return input;
  const configuration = discoveryConfiguration({ configuration: dependencies.configuration, call });
  if (!configuration.ok) return configuration;
  const { connectionId, accountId } = configuration.value;
  const credential = await dependencies.credentials.access({ connectionId, accountId }, optional);
  if (!credential.ok) return credential;
  const request = { url: "https://api.linkedin.com/rest/adAccounts?q=search&pageSize=100", method: "GET" as const, restliMethod: "FINDER" as const };
  const response = await requestLinkedIn({ fetch: dependencies.fetch, request, credential: credential.value, apiVersion: linkedInApiVersion }, optional);
  if (!response.ok) return response;
  const parsed = accounts.safeParse(response.value.body);
  if (!parsed.success) return failure({ code: "protocol_mismatch" });
  const { elements, metadata } = parsed.data;
  return { ok: true, value: accountDiscoveryResult({ rows: elements, hasMore: metadata?.nextPageToken !== undefined }, input.value) };
}
