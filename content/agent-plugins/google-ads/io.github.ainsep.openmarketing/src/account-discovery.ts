import { z } from "zod";
import { accountDiscoveryResult, accountDiscoveryTool, discoveryConfiguration, parseBoundary } from "@open-marketing/contracts";
import type { AccountDiscovery, AccountDiscoveryInput, CallOptions, Outcome, PluginCapabilityDependencies, PluginToolInvocation } from "@open-marketing/contracts";
import { failure, success } from "./schema.ts";
import { accessibleCustomersUrl, createHttpAdapter } from "./transport.ts";

export const accountsDiscoverTool = accountDiscoveryTool({ platform: "Google Ads" });
/** Google omits the list when the sign-in can reach no account. */
const listSchema = z.object({ resourceNames: z.array(z.string().regex(/^customers\/[0-9]{10}$/)).max(1000).optional(), error: z.never().optional() });
type Required = { dependencies: PluginCapabilityDependencies; call: PluginToolInvocation; input: AccountDiscoveryInput };

/** Accounts the signed-in person can open directly: one GET, no paging. Google returns IDs only, so the ID is the label.
 * @complexity O(n), n<=1000, one request of at most 15 seconds and 1 MiB.
 */
export async function discoverAccounts(required: Required, optional?: CallOptions): Promise<Outcome<AccountDiscovery>> {
  const { dependencies, call } = required;
  const configuration = discoveryConfiguration({ configuration: dependencies.configuration, call });
  if (!configuration.ok) return configuration;
  const response = await requestList({ dependencies, call, connection: configuration.value }, optional);
  if (!response.ok) return response;
  if (response.value.status !== 200) return failure({ code: "unavailable", message: "Google account list unavailable" });
  const list = parseBoundary({ schema: listSchema, input: response.value.body });
  if (!list.ok) return list;
  const rows = (list.value.resourceNames ?? []).map(name => ({ id: name.slice("customers/".length) }));
  return success({ value: accountDiscoveryResult({ rows, hasMore: false }, required.input) });
}

/** Fresh credential, one allowlisted GET under a 15 second deadline. */
async function requestList(required: Pick<Required, "dependencies" | "call"> & { connection: { connectionId: string; accountId: string | null } }, optional: CallOptions = {}) {
  const { dependencies, call } = required;
  const signal = AbortSignal.any([AbortSignal.timeout(15000), ...(optional.signal ? [optional.signal] : [])]);
  const { connectionId, accountId } = required.connection;
  const credential = await dependencies.credentials.access({ connectionId, accountId }, { ...optional, signal });
  if (!credential.ok) return credential;
  const developerToken = credential.value.secrets?.developerToken;
  const http = createHttpAdapter({ fetch: dependencies.fetch, observer: dependencies.observer, signal, retainCallerSignal: true });
  return http.get!({ url: accessibleCustomersUrl, timeoutMs: 15000, maxBytes: 1048576, context: call.context, operationId: call.operationId,
    headers: { Authorization: "Bearer " + credential.value.accessToken, ...(developerToken === undefined ? {} : { "developer-token": developerToken }) } });
}
