import { z } from "zod";
import { accountDiscoveryResult, accountDiscoveryTool, discoveryConfiguration, parseBoundary } from "@open-marketing/contracts";
import type { AccountDiscovery, AccountDiscoveryInput, CallOptions, ListedRow, Outcome, PluginCapabilityDependencies, PluginConfiguration, PluginConnectionConfiguration, PluginToolInvocation } from "@open-marketing/contracts";
import { failure, success } from "./schema.ts";
import { accessibleCustomersUrl, createHttpAdapter } from "./transport.ts";

/** No account is bound yet, so the host's credential lookup takes a null account. */
type DiscoveryDependencies = PluginCapabilityDependencies<PluginConfiguration | PluginConnectionConfiguration>;

export const accountsDiscoverTool = accountDiscoveryTool({ platform: "Google Ads" });
/** Google omits the list when the sign-in can reach no account. */
const listSchema = z.object({ resourceNames: z.array(z.string().regex(/^customers\/[0-9]{10}$/)).max(1000).optional(), error: z.never().optional() });
const digits = z.union([z.string(), z.number()]).transform(String);
const clientSchema = z.object({ id: digits, descriptiveName: z.string().max(1000).optional(), manager: z.boolean().optional(), level: digits.optional() });
const clientsSchema = z.object({ results: z.array(z.object({ customerClient: clientSchema })).max(101).optional(), error: z.never().optional() });
type Client = z.infer<typeof clientSchema>;
/** The account itself (level 0) and, for a manager, every account below it. */
const clientsQuery = "SELECT customer_client.id, customer_client.descriptive_name, customer_client.manager, customer_client.level "
  + "FROM customer_client WHERE customer_client.status = 'ENABLED' ORDER BY customer_client.level LIMIT 101";
/** Directly reachable accounts whose names and clients are read; the rest are listed by ID. */
const readLimit = 10;
type Required = { dependencies: DiscoveryDependencies; call: PluginToolInvocation; input: AccountDiscoveryInput };
type Session = { dependencies: DiscoveryDependencies; call: PluginToolInvocation; headers: Record<string, string>; signal: AbortSignal };
type Found = ListedRow & { direct: boolean; manager: boolean; through?: string };

/** Accounts the signed-in person can open directly, then, under each manager, its client accounts.
 * An account that cannot be read is still listed by its ID.
 * @complexity One list GET and at most 10 searches, each at most 15 seconds and 1 MiB.
 */
export async function discoverAccounts(required: Required, optional: CallOptions = {}): Promise<Outcome<AccountDiscovery>> {
  const { dependencies, call, input } = required;
  const configuration = discoveryConfiguration({ configuration: dependencies.configuration, call });
  if (!configuration.ok) return configuration;
  const opened = await openSession({ dependencies, call, connection: configuration.value }, optional);
  if (!opened.ok) return opened;
  const session = opened.value;
  const direct = await directAccounts({ session });
  if (!direct.ok) return direct;
  const roots = input.accountId && direct.value.includes(input.accountId) ? [input.accountId] : direct.value.slice(0, readLimit);
  const read = await Promise.all(roots.map(root => clientsOf({ session, root })));
  const rows = labelled({ found: merged({ direct: direct.value, roots, read }) });
  const incomplete = input.accountId === undefined && unread({ direct: direct.value, read });
  return success({ value: accountDiscoveryResult({ rows, hasMore: incomplete }, input) });
}

/** Fresh credential and one 30 second deadline for the whole discovery. */
async function openSession(required: Pick<Required, "dependencies" | "call"> & { connection: { connectionId: string; accountId: string | null } },
  optional: CallOptions): Promise<Outcome<Session>> {
  const { dependencies, call } = required;
  const signal = AbortSignal.any([AbortSignal.timeout(30000), ...(optional.signal ? [optional.signal] : [])]);
  const { connectionId, accountId } = required.connection;
  const credential = await dependencies.credentials.access({ connectionId, accountId }, { ...optional, signal });
  if (!credential.ok) return credential;
  const developerToken = credential.value.secrets?.developerToken;
  return success({ value: { dependencies, call, signal,
    headers: { Authorization: "Bearer " + credential.value.accessToken, ...(developerToken === undefined ? {} : { "developer-token": developerToken }) } } });
}

/** More directly reachable accounts than are read, or more clients than one search returns. */
function unread(required: { direct: string[]; read: (Client[] | null)[] }): boolean {
  return required.direct.length > readLimit || required.read.some(list => (list?.length ?? 0) > 100);
}

function http({ session }: { session: Session }) {
  const { dependencies, signal } = session;
  return createHttpAdapter({ fetch: dependencies.fetch, observer: dependencies.observer, signal, retainCallerSignal: true });
}

async function directAccounts({ session }: { session: Session }): Promise<Outcome<string[]>> {
  const response = await http({ session }).get!({ url: accessibleCustomersUrl, timeoutMs: 15000, maxBytes: 1048576,
    context: session.call.context, operationId: session.call.operationId, headers: session.headers });
  if (!response.ok) return response;
  if (response.value.status !== 200) return failure({ code: "unavailable", message: "Google account list unavailable" });
  const list = parseBoundary({ schema: listSchema, input: response.value.body });
  if (!list.ok) return list;
  return success({ value: (list.value.resourceNames ?? []).map(name => name.slice("customers/".length)) });
}

/** Null when this one account cannot be read, so it does not hide the others. */
async function clientsOf({ session, root }: { session: Session; root: string }): Promise<Client[] | null> {
  const response = await http({ session }).post({ url: `https://googleads.googleapis.com/v26/customers/${root}/googleAds:search`,
    timeoutMs: 15000, maxBytes: 1048576, context: session.call.context, operationId: session.call.operationId,
    headers: { ...session.headers, "Content-Type": "application/json", "login-customer-id": root }, body: JSON.stringify({ query: clientsQuery }) });
  if (!response.ok || response.value.status !== 200) return null;
  const parsed = clientsSchema.safeParse(response.value.body);
  return parsed.success ? (parsed.data.results ?? []).map(row => row.customerClient) : null;
}

/** One row per account; an account reachable directly needs no manager. */
function merged(required: { direct: string[]; roots: string[]; read: (Client[] | null)[] }): Found[] {
  const found = new Map<string, Found>(required.direct.map(id => [id, { id, direct: true, manager: false }]));
  required.roots.forEach((root, index) => {
    for (const client of required.read[index] ?? []) addClient({ found, client, root });
  });
  return [...found.values()];
}

function addClient({ found, client, root }: { found: Map<string, Found>; client: Client; root: string }): void {
  const known = found.get(client.id);
  const own = { name: client.descriptiveName ?? known?.name, manager: client.manager === true };
  if (known) found.set(client.id, { ...known, ...own });
  else found.set(client.id, { id: client.id, direct: false, through: root, ...own });
}

/** Names, with the ID where two match; managers are marked and listed last. */
function labelled({ found }: { found: Found[] }): ListedRow[] {
  const names = found.map(row => row.name);
  const ordered = [...found].sort((first, second) => Number(first.manager) - Number(second.manager));
  return ordered.map(row => ({ id: row.id, name: label({ row, shared: names.filter(name => name === row.name).length > 1 }),
    ...(row.direct ? {} : { loginAccountId: row.through }) }));
}

function label({ row, shared }: { row: Found; shared: boolean }): string {
  const name = !row.name ? row.id : shared ? `${row.name}, ${row.id}` : row.name;
  if (row.manager) return `${name} (manager account, has no campaigns)`;
  return row.direct ? name : `${name} (through manager ${row.through})`;
}
