import { z } from "zod";
import { capabilityCatalog, type CallContext, type CallOptions, type CapabilityOutput, type Outcome, type PluginCapability, type PluginCapabilityDependencies } from "@open-marketing/contracts";
import { boundedJson, digest, failure, parse } from "./boundary.js";
import { vendorIdSchema } from "./commands.js";
import { boundContext } from "./evidence.js";
import { adsGraphVersion, createConfiguredDispatch, createMetaInstagramFetchDispatch } from "./instagram-fetch.js";
import type { MetaInstagramDispatch } from "./instagram.js";

type Id = "lead.forms-list.v1" | "lead.submissions-read.v1";
type Configured = ReturnType<typeof createConfiguredDispatch>;
type Required = { configured: Configured; dependencies: PluginCapabilityDependencies };
type Read = { context: CallContext; dispatch: MetaInstagramDispatch; connectionId: string; accountId: string; signal: AbortSignal };
const paging = z.object({ next: z.string().min(1).max(8192).optional(), cursors: z.object({ after: z.string().min(1).max(2048) }).optional() }).optional();
const text = z.string().min(1).max(500);
const pagesSchema = z.object({ data: z.array(z.object({ id: vendorIdSchema, name: text, access_token: z.string().min(1).max(4096).optional() })).max(100), paging });
const formsSchema = z.object({ data: z.array(z.object({ id: vendorIdSchema, name: text, status: text.optional() })).max(100), paging });
const submissionSchema = z.object({ id: vendorIdSchema, created_time: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:[+-]\d{4}|Z)$/),
  field_data: z.array(z.object({ name: z.string().max(200), values: z.array(z.string().max(5000)).max(50) })).max(100).optional(),
  custom_disclaimer_responses: z.array(z.object({ is_checked: z.union([z.string().max(10), z.boolean()]).optional() })).max(50).optional() });
const submissionsSchema = z.object({ data: z.array(submissionSchema).max(100), paging });
type Submission = z.infer<typeof submissionSchema>;

/** Lead form readback. Listing needs each page's own token, which never leaves this module; one call
 * makes at most 26 bounded GETs. Submissions are read with the connection's token, one page per call. */
export function createLeadFormCapabilities(required: Required): { [K in Id]: PluginCapability<K> } {
  return {
    "lead.forms-list.v1": (call, options) => invoke({ ...required, id: "lead.forms-list.v1", call, work: read => listForms({ ...required, read }) }, options),
    "lead.submissions-read.v1": (call, options) => invoke({ ...required, id: "lead.submissions-read.v1", call,
      work: read => readSubmissions({ read, input: capabilityCatalog["lead.submissions-read.v1"].input.parse(call.input) }) }, options),
  };
}

async function invoke<K extends Id>(required: Required & { id: K; call: Parameters<PluginCapability<K>>[0]; work(read: Read): Promise<Outcome<unknown>> }, optional?: CallOptions): Promise<Outcome<CapabilityOutput<K>>> {
  try {
    if (!required.configured.ok) return required.configured;
    const { configuration, dispatch } = required.configured.value;
    const { scope, connectionId, accountId } = configuration;
    const context = boundContext({ binding: { scope, connectionId, accountId }, call: required.call });
    if (!context.ok) return context;
    if (!capabilityCatalog[required.id].input.safeParse(required.call.input).success) return failure({ code: "invalid_input", message: "Invalid Meta lead form input" });
    const signal = AbortSignal.any([AbortSignal.timeout(30000), ...(optional?.signal ? [optional.signal] : [])]);
    const result = await required.work({ context: context.value, dispatch, connectionId, accountId, signal });
    if (!result.ok) return result;
    const output = capabilityCatalog[required.id].output.safeParse(result.value);
    return output.success ? { ok: true, value: output.data as CapabilityOutput<K> } : failure({ code: "invalid_input", message: "Invalid Meta lead form output" });
  } catch { return failure({ code: "unavailable", message: "Meta lead form read unavailable" }); }
}

async function get<T>(required: { read: Read; path: string; parameters: Record<string, string>; schema: z.ZodType<T> }): Promise<Outcome<T>> {
  const { context, connectionId, accountId, dispatch, signal } = required.read;
  if (signal.aborted) return failure({ code: "cancelled", message: "Meta lead form read cancelled or timed out" });
  const response = await dispatch({ context, connectionId, operationId: context.correlationId,
    effect: { operationId: context.correlationId, connectionId, accountId, effects: ["read"], argumentsDigest: digest({ value: { path: required.path } }), moneyExposure: null, requiredLimit: null },
    request: { method: "GET", endpoint: `https://graph.facebook.com/${adsGraphVersion}/${required.path}`, parameters: required.parameters }, timeoutMs: 15000 }, { signal });
  if (!response.ok) return leadAccess(response);
  const json = boundedJson({ input: response.value, maxBytes: 1048576 });
  return json.ok ? parse({ schema: required.schema, input: json.value }) : json;
}

const lacksLeadAccess = "This Meta connection lacks lead access. It needs the leads_retrieval and pages_manage_ads permissions: grant both to the connection's token and save it again.";

/** Meta codes 10 and 200-299 are permission refusals; say what to grant in place of the raw vendor error. */
function leadAccess(failed: Extract<Outcome<unknown>, { ok: false }>): Outcome<never> {
  const code = /^\{"vendorError":\{"httpStatus":\d+,"code":(\d+)/.exec(failed.error.message)?.[1];
  if (code === undefined || !(code === "10" || (Number(code) >= 200 && Number(code) <= 299))) return failed;
  return failure({ code: "forbidden", message: lacksLeadAccess });
}

/** A page the person cannot read is skipped and reported as an incomplete list. */
async function listForms(required: Required & { read: Read }): Promise<Outcome<CapabilityOutput<"lead.forms-list.v1">>> {
  const pages = await get({ read: required.read, path: "me/accounts", parameters: { fields: "id,name,access_token", limit: "100" }, schema: pagesSchema });
  if (!pages.ok) return pages;
  const forms: CapabilityOutput<"lead.forms-list.v1">["forms"] = [];
  const owned = pages.value.data.filter(page => page.access_token);
  let complete = !pages.value.paging?.next && owned.length === pages.value.data.length && owned.length <= 25;
  let refused: Outcome<never> | undefined;
  let answered = 0;
  for (const page of owned.slice(0, 25)) {
    const result = await get({ read: { ...required.read, dispatch: pageDispatch({ dependencies: required.dependencies, accessToken: page.access_token! }) },
      path: `${page.id}/leadgen_forms`, parameters: { fields: "id,name,status", limit: "100" }, schema: formsSchema });
    if (!result.ok) { refused = result; complete = false; continue; }
    answered += 1;
    if (result.value.paging?.next) complete = false;
    forms.push(...result.value.data.map(form => ({ formId: form.id, formName: form.name, pageId: page.id, pageName: page.name, ...(form.status ? { status: form.status } : {}) })));
  }
  return refused && !answered ? refused : { ok: true, value: { forms, complete } };
}

function pageDispatch(required: { dependencies: PluginCapabilityDependencies; accessToken: string }): MetaInstagramDispatch {
  return createMetaInstagramFetchDispatch({ fetch: required.dependencies.fetch, pacing: required.dependencies,
    credentials: { access: async () => ({ ok: true, value: { accessToken: required.accessToken } }) } });
}

async function readSubmissions(required: { read: Read; input: { formId: string; after?: string } }): Promise<Outcome<unknown>> {
  const { formId, after } = required.input;
  if (!vendorIdSchema.safeParse(formId).success) return failure({ code: "invalid_input", message: "Invalid Meta lead form ID" });
  const page = await get({ read: required.read, path: `${formId}/leads`, schema: submissionsSchema,
    parameters: { fields: "id,created_time,field_data,custom_disclaimer_responses", limit: "100", ...(after ? { after } : {}) } });
  if (!page.ok) return page;
  const next = page.value.paging?.next ? page.value.paging.cursors?.after : undefined;
  return { ok: true, value: { submissions: page.value.data.map(submission), ...(next ? { nextCursor: next } : {}) } };
}

function submission(row: Submission) {
  const fields = new Map((row.field_data ?? []).map(field => [field.name, field.values[0]?.trim().slice(0, 500)]));
  const first = ({ names }: { names: string[] }) => names.map(name => fields.get(name)).find(Boolean);
  const name = first({ names: ["full_name"] }) ?? [first({ names: ["first_name"] }), first({ names: ["last_name"] })].filter(Boolean).join(" ").slice(0, 500);
  const email = first({ names: ["email", "work_email"] });
  const phone = first({ names: ["phone_number", "work_phone_number"] });
  return { submissionId: row.id, submittedAt: Date.parse(row.created_time.replace(/([+-]\d{2})(\d{2})$/, "$1:$2")), consent: consent(row),
    ...(name ? { name } : {}), ...(email ? { email } : {}), ...(phone ? { phone } : {}) };
}

/** Only the form's own consent boxes count: all ticked is reported consent, any unticked is not granted. */
function consent(row: Submission): "unknown" | "not_granted" | "reported_granted" {
  const boxes = row.custom_disclaimer_responses ?? [];
  if (!boxes.length) return "unknown";
  return boxes.every(box => box.is_checked === true || box.is_checked === "1") ? "reported_granted" : "not_granted";
}
