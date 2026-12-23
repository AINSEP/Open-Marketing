import { z } from "zod";
import { epochSchema, idSchema } from "@open-marketing/contracts";
import type { CallContext, CallOptions, CapabilityInput, CapabilityOutput, Outcome } from "@open-marketing/contracts";
import { searchResultPage } from "./metrics.ts";
import { failure, success } from "./schema.ts";
import { maxSearchPageBytes, requestSearch, type ReadDependencies } from "./transport.ts";

type Source = { dependencies: ReadDependencies; context: CallContext };
type Forms = CapabilityOutput<"lead.forms-list.v1">;
type Submissions = CapabilityOutput<"lead.submissions-read.v1">;
const formIdSchema = z.string().regex(/^[1-9][0-9]{0,18}$/);
const vendorText = z.string().min(1).max(500);
const maxForms = 2500;
const maxSubmissions = 100;
const vendorPageSize = 10000;
const vendorToken = z.string().min(1).max(2048);
const pageOffset = z.strictObject({ pageToken: vendorToken.optional(),
  offset: z.number().int().positive().max(vendorPageSize - 1), anchor: idSchema });
type PagePosition = { pageToken?: string; offset: number; anchor?: string };
const offsetPrefix = "~";

const accountRow = z.object({ customer: z.object({ id: idSchema, descriptiveName: z.string().max(500).optional() }) });
const formRow = z.object({ asset: z.object({ id: formIdSchema, resourceName: idSchema,
  name: z.string().max(500).optional(), leadFormAsset: z.object({ headline: vendorText }) }) });

/** Query account metadata separately because an account with zero forms still has an identity. */
async function leadAccount(required: Source, options?: CallOptions): Promise<Outcome<{ id: string; name: string }>> {
  const raw = await requestSearch({ ...required, query: "SELECT customer.id, customer.descriptive_name FROM customer LIMIT 2" }, options);
  if (!raw.ok) return raw;
  const result = searchResultPage({ value: raw.value, maxRows: 2 });
  if (!result.ok) return result;
  const rows = accountRow.array().length(1).safeParse(result.value.rows);
  if (!rows.success || result.value.nextPageToken) return failure({ code: "unavailable", message: "Google account metadata unavailable" });
  const { id, descriptiveName } = rows.data[0].customer;
  if (id !== required.dependencies.binding.customerId) return failure({ code: "forbidden", message: "Foreign Google lead account" });
  return success({ value: { id, name: descriptiveName?.trim() || id } });
}

function assetName({ customerId, formId }: { customerId: string; formId: string }): string {
  return "customers/" + customerId + "/assets/" + formId;
}

/** Form assets are read from the current customer. A capped or paginated result says it is incomplete. */
export async function listLeadForms(required: Source, options?: CallOptions): Promise<Outcome<Forms>> {
  const account = await leadAccount(required, options);
  if (!account.ok) return account;
  const raw = await requestSearch({ ...required,
    query: "SELECT asset.id, asset.resource_name, asset.name, asset.lead_form_asset.headline FROM asset WHERE asset.type = 'LEAD_FORM' LIMIT " + (maxForms + 1) }, options);
  if (!raw.ok) return raw;
  const page = searchResultPage({ value: raw.value, maxRows: maxForms + 1 });
  if (!page.ok) return page;
  const rows = formRow.array().safeParse(page.value.rows);
  if (!rows.success) return failure({ code: "invalid_input", message: "Invalid Google lead form" });
  const { id: pageId, name: pageName } = account.value;
  if (rows.data.some(({ asset }) => asset.resourceName !== assetName({ customerId: pageId, formId: asset.id })))
    return failure({ code: "forbidden", message: "Foreign Google lead form" });
  const forms = rows.data.slice(0, maxForms).map(({ asset }) => ({ formId: asset.id,
    formName: asset.name?.trim() || asset.leadFormAsset.headline, pageId, pageName }));
  return success({ value: { forms, complete: rows.data.length <= maxForms && !page.value.nextPageToken } });
}

const submissionRow = z.object({ leadFormSubmissionData: z.object({ id: idSchema, resourceName: idSchema, asset: idSchema,
  submissionDateTime: z.string().max(40), leadFormSubmissionFields: z.array(z.object({
    fieldType: idSchema, fieldValue: z.string().max(500).optional(),
  })).max(100).optional() }) });
type SubmissionData = z.infer<typeof submissionRow>["leadFormSubmissionData"];
const dateTime = z.iso.datetime({ offset: true });

function contactFields({ fields = [] }: { fields?: SubmissionData["leadFormSubmissionFields"] }) {
  const answers = new Map(fields.map(({ fieldType, fieldValue }) => [fieldType, fieldValue?.trim() || undefined]));
  const joinedName = [answers.get("FIRST_NAME"), answers.get("LAST_NAME")].filter(Boolean).join(" ").slice(0, 500);
  const name = answers.get("FULL_NAME") ?? joinedName;
  const email = answers.get("EMAIL") ?? answers.get("WORK_EMAIL");
  const phone = answers.get("PHONE_NUMBER") ?? answers.get("WORK_PHONE");
  // An absent answer is left out, not set to undefined: the host's tool reply accepts JSON values only.
  return { ...(name ? { name } : {}), ...(email ? { email } : {}), ...(phone ? { phone } : {}) };
}

function submission({ row, asset, customerId }: { row: Record<string, unknown>; asset: string; customerId: string }): Outcome<Submissions["submissions"][number]> {
  const checked = submissionRow.safeParse(row);
  if (!checked.success) return failure({ code: "invalid_input", message: "Invalid Google lead submission" });
  const data = checked.data.leadFormSubmissionData;
  if (data.asset !== asset || data.resourceName !== "customers/" + customerId + "/leadFormSubmissionData/" + data.id)
    return failure({ code: "forbidden", message: "Foreign Google lead submission" });
  const iso = dateTime.safeParse(data.submissionDateTime.replace(" ", "T"));
  const timestamp = epochSchema.safeParse(iso.success ? Date.parse(iso.data) : undefined);
  if (!timestamp.success) return failure({ code: "invalid_input", message: "Invalid Google lead submission time" });
  // Google exposes field answers and no consent declaration. Custom questions have no standardized consent meaning.
  return success({ value: { submissionId: data.id, submittedAt: timestamp.data, consent: "unknown", ...contactFields({ fields: data.leadFormSubmissionFields }) } });
}

function parsePosition({ after }: { after?: string }): Outcome<PagePosition> {
  if (!after?.startsWith(offsetPrefix)) return success({ value: { pageToken: after, offset: 0 } });
  try {
    const parsed = pageOffset.safeParse(JSON.parse(after.slice(offsetPrefix.length)));
    if (parsed.success) return success({ value: parsed.data });
  } catch { /* A malformed local cursor must not reach the provider. */ }
  return failure({ code: "invalid_input", message: "Invalid Google lead cursor" });
}

function nextPosition({ end, count, rowsLeft, currentToken, nextToken, anchor }: {
  end: number; count: number; rowsLeft: boolean; currentToken?: string; nextToken?: string; anchor?: string;
}): Outcome<string | undefined> {
  if (!rowsLeft) {
    if (nextToken && nextToken === currentToken) return failure({ code: "invalid_input", message: "Repeated Google lead page token" });
    if (nextToken && !vendorToken.safeParse(nextToken).success) return failure({ code: "limit_exceeded", message: "Google lead cursor exceeds bounds" });
    return success({ value: nextToken || undefined });
  }
  const local = offsetPrefix + JSON.stringify({ pageToken: currentToken, offset: end, anchor });
  if (count === 0 || !vendorToken.safeParse(local).success) return failure({ code: "limit_exceeded", message: "Google lead cursor exceeds bounds" });
  return success({ value: local });
}

/** Search returns up to 10,000 rows and rejects page_size. Split the same vendor page into
 * contract-sized chunks. A partial-chunk cursor retains the vendor token and the preceding
 * submission ID so a changed page cannot silently skip rows on replay. */
function projectPage(required: { rows: Record<string, unknown>[]; nextToken?: string; position: PagePosition;
  asset: string; customerId: string }): Outcome<Submissions> {
  const { rows, position: { offset, anchor, pageToken } } = required;
  if (offset > 0) {
    const prior = submissionRow.safeParse(rows[offset - 1]);
    if (!prior.success || prior.data.leadFormSubmissionData.id !== anchor)
      return failure({ code: "conflict", message: "Google lead page changed; start again from the first page" });
  }
  const end = Math.min(offset + maxSubmissions, rows.length);
  const submissions: Submissions["submissions"] = [];
  for (const row of rows.slice(offset, end)) {
    const item = submission({ ...required, row });
    if (!item.ok) return item;
    submissions.push(item.value);
  }
  const next = nextPosition({ end, count: submissions.length, rowsLeft: end < rows.length, currentToken: pageToken,
    nextToken: required.nextToken, anchor: submissions.at(-1)?.submissionId });
  if (!next.ok) return next;
  return success({ value: next.value ? { submissions, nextCursor: next.value } : { submissions } });
}

export async function readLeadSubmissions(required: Source & { input: CapabilityInput<"lead.submissions-read.v1"> },
  options?: CallOptions): Promise<Outcome<Submissions>> {
  const form = formIdSchema.safeParse(required.input.formId);
  if (!form.success) return failure({ code: "invalid_input", message: "Invalid Google lead form ID" });
  const position = parsePosition({ after: required.input.after });
  if (!position.ok) return position;
  const customerId = required.dependencies.binding.customerId;
  const asset = assetName({ customerId, formId: form.data });
  const query = "SELECT lead_form_submission_data.id, lead_form_submission_data.resource_name, lead_form_submission_data.asset, "
    + "lead_form_submission_data.submission_date_time, lead_form_submission_data.lead_form_submission_fields "
    + "FROM lead_form_submission_data WHERE lead_form_submission_data.asset = '" + asset + "'";
  // Google fixes the page at 10,000 rows, so a busy form's reply is far larger than other searches.
  const raw = await requestSearch({ ...required, query, pageToken: position.value.pageToken, maxResponseBytes: maxSearchPageBytes }, options);
  if (!raw.ok) return raw;
  const page = searchResultPage({ value: raw.value, maxRows: vendorPageSize, maxBytes: maxSearchPageBytes });
  if (!page.ok) return page;
  return projectPage({ rows: page.value.rows, nextToken: page.value.nextPageToken, position: position.value, asset, customerId });
}
