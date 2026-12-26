import { z } from "zod";
import { callContextSchema, campaignDeploymentReceiptSchema, campaignValidateInputSchema, definePluginTools, idSchema, parseBoundary } from "@open-marketing/contracts";
import type { AccountDiscoveryInput, CallContext, CallOptions, CampaignDeploymentReceipt, CampaignDeploymentRequired, CampaignValidateOutput, EffectCategory, Outcome, PluginCapability, PluginCapabilityDependencies, PluginConfiguration, PluginConnectionConfiguration, PluginTool, PluginToolInvocation, PluginToolsFactory } from "@open-marketing/contracts";
import { accountsDiscoverTool, discoverAccounts } from "./account-discovery.ts";
import { createGooglePlugin, prepareCreation } from "./plugin.ts";
import { addNegativeKeyword, negativeKeywordInputSchema } from "./negative-keywords.ts";
import { asRecord } from "./readback.ts";
import { digest, operationIdentity } from "./rules.ts";
import { failure, protect, success } from "./schema.ts";
import { campaignDeploymentPlanSchema, planSchema, toolInputSchemas } from "./schemas.ts";
import { mutateBatch, createCallTransport, readAccount, readContext } from "./transport.ts";
import { searchTermsInputSchema, searchTermsReport } from "./search-terms.ts";
import type { AccountBinding, GoogleTransportPort, OperationJournalPort, OperationRecord, Receipt, SearchPlan, ToolName } from "./types.ts";

type HostedToolDependencies = PluginCapabilityDependencies<PluginConfiguration | PluginConnectionConfiguration>;

export const descriptions: Record<ToolName, string> = {
  list_accounts: `Read the one Google Ads account scoped to this connection.
Use when: You need the connected customer ID, currency, time zone or whether it is a test account.
Don't use when: You need the settings for one campaign — use vendor_google_ads_read_campaign instead.
Arguments: The account is chosen by the host's verified connection binding.
Returns: An account object with customerId, currency, timezone and testAccount. Use customerId to identify the bound account.
Side effects: None; read-only.
Fails when: The connection or account fails the Google tool binding check (forbidden).`,
  read_campaign: `Read a bounded Google Search campaign hierarchy with its current settings.
Use when: You want to inspect the campaign, ad groups, ads and status for a known campaign ID.
Don't use when: You only need the currently configured average daily budget — use vendor_google_ads_read_budget instead.
Arguments: Provide the numeric campaign ID for the scoped Google Ads customer.
Returns: A hierarchy with status, budget fields and related entities. Use campaignId and status to identify the current campaign.
Side effects: None; read-only.
Fails when: The campaign ID is invalid (invalid_input) or the account binding does not match (forbidden).`, read_budget: `Read the configured average daily budget for one Google Search campaign.
Use when: You need to check the current non-shared budget and the account currency.
Don't use when: You want actual served costs over a date range — use vendor_google_ads_report instead.
Arguments: Provide the numeric campaign ID. Read the amount in account-currency micros. The budget represents an average.
Returns: A campaign hierarchy including averageDailyBudgetMicros, currency and sharedBudget. Use these fields to interpret the amount.
Side effects: None; read-only.
Fails when: The budget query fails validation (invalid_input) or the Google account scope does not match (forbidden).`,
  report: `Read daily served cost, clicks and impressions for the connected Google Ads account.
Use when: You need a bounded account report rather than a configured budget.
Don't use when: You want individual search terms for a campaign — use vendor_google_ads_search_terms_report instead.
Arguments: Use account-local calendar dates, at most 31 days. Cost is served cost in currency micros.
Returns: An account report with items, currency and timezone. Read each item's date and costMicros for daily totals.
Side effects: None; read-only.
Fails when: Report input is invalid (invalid_input) or the named Google connection and account are outside the binding (forbidden).`,
  create_paused: `The legacy command for creating a paused Google Search campaign is unavailable here.
Use when: You are identifying which legacy API corresponds to a paused Search plan.
Don't use when: You want to create a real paused Google campaign through this catalog — use om_campaign_deploy_paused instead.
Arguments: The legacy command expects the full reviewed Search plan, including budget, targeting and ad content.
Returns: No creation receipt is produced by this hosted legacy command.
Side effects: None while unavailable. It performs no provider writes.
Fails when: The hosted legacy path requires a durable controlled-plan journal and verified billing evidence (unavailable).`,
  activate: `The legacy Google Search activation command is unavailable here.
Use when: You need to understand an older campaign activation reference in Google tool records.
Don't use when: You want to activate an eligible paused campaign with exact approval — use om_campaign_activate instead.
Arguments: The legacy command takes the numeric Google Search campaign ID.
Returns: No activation receipt is returned by the hosted legacy command.
Side effects: None while unavailable. It does not start ads.
Fails when: The hosted account does not have the controlled plan journal and billing evidence required by this command (unavailable).`,
  set_budget: `The legacy Google Search budget-change command is unavailable here.
Use when: You need to identify a legacy operation that references an average daily budget change.
Don't use when: You want to inspect a campaign's current budget — use vendor_google_ads_read_budget instead.
Arguments: The legacy input uses Google campaignId and averageDailyBudgetMicros as integer currency micros.
Returns: No budget update receipt is produced by this hosted command.
Side effects: None while unavailable. It leaves the campaign budget alone.
Fails when: Hosted legacy budget changes require verified billing evidence and a durable control journal (unavailable).`,
  pause: `The legacy direct Google Search pause command is unavailable here.
Use when: You need to identify a legacy Google pause operation.
Don't use when: You want to stop a campaign that Open Marketing deployed to Google Ads — use om_campaign_pause instead.
Arguments: The legacy command takes the numeric Google Search campaign ID.
Returns: No platform pause receipt is returned by the hosted legacy command.
Side effects: None while unavailable. It does not stop the campaign at the provider.
Fails when: The legacy pause cannot run without its hosted controlled-plan journal and billing binding (unavailable).`,
  reconcile: `The legacy Google campaign readback command is unavailable here.
Use when: You need to identify the older operation for recovering a Google write receipt.
Don't use when: You want to recover a paused deployment or activation through the workspace — use om_campaign_reconcile_deployment instead.
Arguments: For workspace reconciliation, use the deployment or activation operation ID from the campaign detail.
Returns: No readback is returned by this hosted legacy command.
Side effects: None while unavailable. It never retries an uncertain Google write.
Fails when: Reconciliation cannot use an unconfigured legacy operation journal (unavailable).`,
};

const unavailableReason = "NEEDS: Google durable controlled-plan journal and verified billing evidence";
const effects: Record<ToolName, EffectCategory[]> = {
  list_accounts: ["read"], read_campaign: ["read"], read_budget: ["read"], report: ["read"],
  create_paused: ["write"], activate: ["write", "ad_spend"], set_budget: ["write", "ad_spend"],
  pause: ["write"], reconcile: ["read"],
};
/** Fixed declarations and parser share closed Zod inputs; effects confer no authority. */
const defined = definePluginTools({ tools: [...Object.entries(toolInputSchemas).map(([name, inputSchema]) => ({
  name, description: descriptions[name as ToolName], inputSchema: inputSchema.describe("Arguments for this Google Search account command."), effects: effects[name as ToolName],
  ...(effects[name as ToolName].every(effect => effect === "read") && name !== "reconcile"
    ? { capabilityId: "google-ads.reporting.v1" } : { unavailableReason }),
})),
{ name: "search_terms_report", description: `Read the highest-cost reported search terms for a Google Search campaign.
Use when: You want query-level served cost, clicks or impressions to assess a specific campaign.
Don't use when: You want a daily account overview — use vendor_google_ads_report instead.
Arguments: Provide the numeric campaign ID and a half-open account-local date range of up to 31 days.
Returns: Up to 50 rows in descending served cost. Check truncated and remember Google can omit low-volume terms.
Side effects: None; read-only.
Fails when: The campaign or date selection is invalid (invalid_input) or the response contains a different campaign (forbidden).`, inputSchema: searchTermsInputSchema.describe("Campaign and reporting dates for the search terms."), effects: ["read"], capabilityId: "search.terms.report.v1" },
{ name: "add_negative_keyword", description: `Add an exact negative keyword to a Google Search campaign or ad group.
Use when: You have reviewed a reported search term and want to exclude that exact term.
Don't use when: You only want to inspect candidate terms — use vendor_google_ads_search_terms_report instead.
Arguments: Use the campaign and optional ad-group IDs from verified account evidence. Provide one phrase of 1–80 characters and at most 10 words.
Returns: created, already_present or unknown, with the exact target and resourceName when available. Reconcile unknown before another request.
Side effects: Creates an exact-match exclusion only when no matching exclusion exists. It does not rewrite the ad or raise spend.
Fails when: The phrase is malformed (invalid_input), account membership cannot be verified (forbidden), or negative keyword evidence is incomplete (unavailable).`, inputSchema: negativeKeywordInputSchema.describe("Exact negative keyword and its advertising target."), effects: ["write"], capabilityId: "add.negative.keyword.v1" },
  accountsDiscoverTool,
] });
export const tools: PluginTool[] = defined.tools;
export const parseTool: (required: { name: string; input: unknown }) => Outcome<unknown> = defined.parseTool;
const extraTools: Record<string, (required: Parameters<typeof searchTermsReport>[0]) => Promise<Outcome<unknown>>> = {
  search_terms_report: searchTermsReport, add_negative_keyword: addNegativeKeyword,
};

/** Inert fixed tool ABI; resolve binding and credentials afresh for each host invocation.
 * Invalid, unavailable and foreign calls fail before credential reads or fetches.
 * @returns Bounded reads and exact-negative creation; unavailable legacy writes retain typed failures.
 * @example createTools({ configuration, credentials, fetch, clock, observer, wait }).invoke(call)
 * @complexity One metadata search plus the selected handler's bounded reads; no retries.
 */
export function createTools(required: HostedToolDependencies): ReturnType<PluginToolsFactory> {
  return { invoke: (call, optional) => protect({ work: () => call.name === accountsDiscoverTool.name
    ? discover({ dependencies: required, call }, optional) : invokeTool({ dependencies: required, call }, optional) }) };
}

/** Listing accounts needs no linked account, so it runs before the account-scoped transport is built. */
async function discover({ dependencies, call }: { dependencies: HostedToolDependencies; call: PluginToolInvocation }, optional?: CallOptions): Promise<Outcome<unknown>> {
  const parsed = parseTool({ name: call.name, input: call.input });
  if (!parsed.ok) return parsed;
  return discoverAccounts({ dependencies, call, input: parsed.value as AccountDiscoveryInput }, optional);
}

/** Validate the fixed ABI before per-call account lookup; operationId is host-owned. */
async function invokeTool({ dependencies, call }: { dependencies: HostedToolDependencies; call: PluginToolInvocation }, optional?: CallOptions): Promise<Outcome<unknown>> {
  const parsed = parseTool({ name: call.name, input: call.input });
  if (!parsed.ok) return parsed;
  const operationId = parseBoundary({ schema: idSchema, input: call.operationId });
  if (!operationId.ok) return operationId;
  const tool = tools.find(tool => tool.name === call.name)!;
  if (tool.unavailableReason) return unavailable();
  const configured = createCallTransport({ dependencies }, optional);
  if (!configured.ok) return configured;
  const context = parseBoundary({ schema: callContextSchema, input: call.context });
  if (!context.ok) return context;
  const { configuration, transport } = configured.value;
  if (context.value.scope.ownerId !== configuration.scope.ownerId || context.value.scope.workspaceId !== configuration.scope.workspaceId
    || call.connection.connectionId !== configuration.connectionId || call.connection.accountId !== configuration.accountId) return failure({ code: "forbidden", message: "Google tool binding mismatch" });
  const serviceContext = { ...context.value, principal: { kind: "service" as const, serviceId: "om-agent-plugin-backends" } };
  const binding = await accountBinding({ dependencies: { ...configured.value, clock: dependencies.clock }, context: serviceContext,
    mode: "read_only", schemaFingerprint: digest({ value: tool.inputSchema }) }, optional);
  if (!binding.ok) return binding;
  const extra = extraTools[call.name];
  // The host governs extra writes; the legacy adapter remains read-only.
  if (extra) return extra({ binding: binding.value, transport, clock: dependencies.clock, context: serviceContext, operationId: operationId.value, input: parsed.value });
  const adapter = createGooglePlugin({ binding: binding.value, transport, clock: dependencies.clock,
    journal: { claim: unavailable, append: unavailable, get: unavailable, findCampaign: unavailable },
    authority: { dispatch: unavailable, billing: unavailable },
  });
  return adapter.invoke({ context: serviceContext, name: call.name, arguments: { ...parsed.value as Record<string, unknown>, operationId: operationId.value } });
}

/** Both callers validate identity before this one metadata read and binding projection.
 * Prepared dependencies preserve that ordering without constructing another transport.
 * @returns API-derived account facts or the existing typed metadata failure.
 * @complexity O(1) projection and one bounded customer search, no retained credentials.
 */
async function accountBinding(required: { dependencies: Parameters<typeof readAccount>[0]["dependencies"] & { configuration: PluginConfiguration }; context: CallContext; mode: AccountBinding["mode"]; schemaFingerprint: string }, optional?: CallOptions): Promise<Outcome<AccountBinding>> {
  const account = await readAccount(required, optional);
  if (!account.ok) return account;
  return success({ value: { ...required.dependencies.binding, currency: account.value.currencyCode, timezone: account.value.timeZone,
    mode: required.mode, pluginDigest: required.dependencies.configuration.pluginDigest, schemaFingerprint: required.schemaFingerprint } });
}

/** Deploy a paused Search campaign using the owning host job's durable checkpoints.
 * Existing saved claims return their receipt without resending. Sandbox accounts only.
 * @returns A paused receipt or typed boundary/checkpoint failure; no automatic retries.
 * @complexity One metadata read, at most one mutate, then fixed bounded hierarchy reads.
 * @example deployCampaignPaused({ context, operationId, plan, connectionId, accountId, dependencies, checkpoint, saved })
 */
export function deployCampaignPaused(required: CampaignDeploymentRequired, optional?: CallOptions): Promise<Outcome<CampaignDeploymentReceipt>> {
  return protect({ work: () => deployment({ required, mode: "sandbox" }, optional) });
}

/** Reconcile a saved Google journal using searches only; never resubmit creation.
 * @returns Paused receipt or typed failure; host checkpoints the observation.
 * @complexity One metadata lookup and a fixed number of bounded hierarchy searches.
 * @example readCampaignDeployment({ context, operationId, plan, connectionId, accountId, dependencies, checkpoint, saved })
 */
export function readCampaignDeployment(required: CampaignDeploymentRequired, optional?: CallOptions): Promise<Outcome<CampaignDeploymentReceipt>> {
  return protect({ work: () => deployment({ required, mode: "read_only" }, optional) });
}

/** Shared deployment/validation binding: closed plan and identity before metadata egress.
 * Returns typed boundary/account failures; one bounded metadata read, no retained credentials. */
async function deploymentBinding(input: { required: Pick<CampaignDeploymentRequired, "plan" | "dependencies" | "context" | "connectionId" | "accountId">; mode: "sandbox" | "read_only" }, optional?: CallOptions): Promise<Outcome<{ plan: SearchPlan; context: CallContext; binding: AccountBinding; transport: GoogleTransportPort }>> {
  const { required, mode } = input;
  const plan = parseBoundary({ schema: campaignDeploymentPlanSchema, input: required.plan });
  if (!plan.ok) return plan;
  const configured = createCallTransport({ dependencies: required.dependencies }, optional);
  if (!configured.ok) return configured;
  const { configuration, transport } = configured.value;
  if (required.connectionId !== configuration.connectionId || required.accountId !== configuration.accountId) return failure({ code: "forbidden", message: "Google deployment binding mismatch" });
  const context = { ...required.context, principal: { kind: "service" as const, serviceId: "om-campaign-deployment" } };
  const bound = await accountBinding({ dependencies: { ...configured.value, clock: required.dependencies.clock }, context, mode, schemaFingerprint: digest({ value: planSchema }) }, optional);
  if (!bound.ok) return bound;
  return success({ value: { plan: plan.value, context, binding: bound.value, transport } });
}

/** Vendor dry run of creation's exact atomic body, with sandbox account checks and no journal.
 * @returns Validated only for a parsed error-free response; provider failures remain typed.
 * @example validateCampaignDeployment({ dependencies, call }, { signal })
 * @complexity Creation's bounded metadata/goal reads plus one bounded mutate; no retries. */
export async function validateCampaignDeployment(required: { dependencies: PluginCapabilityDependencies; call: Parameters<PluginCapability<"campaign.validate.v1">>[0] }, optional?: CallOptions): Promise<Outcome<CampaignValidateOutput>> {
  const input = parseBoundary({ schema: campaignValidateInputSchema, input: required.call.input });
  if (!input.ok) return input;
  const context = readContext({ context: required.call.context });
  if (!context.ok) return context;
  const configured = await deploymentBinding({ required: { dependencies: required.dependencies, context: context.value,
    ...required.call.connection, plan: input.value.plan }, mode: "sandbox" }, optional);
  if (!configured.ok) return configured;
  const { binding, transport, plan, context: serviceContext } = configured.value;
  const operationId = input.value.operationId;
  const prepared = await prepareCreation({ dependencies: { binding, transport, clock: required.dependencies.clock },
    context: serviceContext, call: { name: "create_paused", arguments: { operationId, plan } } });
  if (!prepared.ok) return prepared;
  const response = await mutateBatch({ transport, operations: prepared.value.operations, context: serviceContext, operationId }, { validateOnly: true });
  if (!response.ok) return response;
  const result = parseBoundary({ schema: z.record(z.string(), z.unknown()), input: response.value });
  if (!result.ok) return result;
  if (Object.hasOwn(result.value, "partialFailureError")) return failure({ code: "unavailable", message: "Google campaign validation failed" });
  return success({ value: { status: "validated" } });
}

/** Lift the existing host adapter; per-call binding and journal contain no global state. */
async function deployment(input: { required: CampaignDeploymentRequired; mode: "sandbox" | "read_only" }, optional?: CallOptions): Promise<Outcome<CampaignDeploymentReceipt>> {
  const { required, mode } = input;
  const configured = await deploymentBinding(input, optional);
  if (!configured.ok) return configured;
  const { binding, transport, context, plan } = configured.value;
  const journal = deploymentJournal({ required, binding });
  const adapter = createGooglePlugin({ binding, transport, clock: required.dependencies.clock, journal,
    authority: { dispatch: input => input.execute(), billing: unavailable },
  });
  const result = await adapter.invoke({ context, name: mode === "sandbox" ? "create_paused" : "reconcile",
    arguments: { operationId: required.operationId, ...(mode === "sandbox" ? { plan } : {}) } });
  if (!result.ok) return result;
  const receipt = result.value as Receipt;
  return parseBoundary({ schema: campaignDeploymentReceiptSchema, input: { ...receipt, state: "paused", entityIds: receipt.references ?? [] } });
}

/** Adapt only this invocation's checkpoints to the existing journal ABI.
 * Failed append leaves the previous durable record; provider references stay in the receipt.
 * @complexity O(1) journal entries; bounded record owned by the existing Search plan schema.
 */
function deploymentJournal({ required, binding }: { required: CampaignDeploymentRequired; binding: AccountBinding }): OperationJournalPort {
  const key = operationIdentity({ binding, operationId: required.operationId }).key;
  let record = asRecord({ value: required.saved.record }).key === key ? required.saved.record as OperationRecord : null;
  return {
    async claim(input) {
      if (required.saved.record !== null) return success({ value: { acquired: false, record: required.saved.record as OperationRecord } });
      const saved = await required.checkpoint({ step: "google", phase: "dispatch", record: input.record });
      if (!saved.ok) return saved;
      record = input.record;
      return success({ value: { acquired: true, record } });
    },
    async append(input) {
      const saved = await required.checkpoint({ step: "google", phase: "observation", record: input.record });
      if (saved.ok) record = input.record;
      return saved;
    },
    async get() { return success({ value: record }); },
    findCampaign: unavailable,
  };
}
/** No durable controlled-plan lookup/billing evidence is granted through deployment. */
async function unavailable(): Promise<Outcome<never>> {
  return failure({ code: "unavailable", message: unavailableReason });
}
