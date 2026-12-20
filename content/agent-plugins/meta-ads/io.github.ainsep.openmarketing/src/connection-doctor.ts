import { z } from "zod";
import type { Outcome } from "@open-marketing/contracts";
import { vendorIdSchema } from "./commands.js";
import type { InstagramGraphCall } from "./instagram-post.js";
import { readTokenAccess } from "./token-access.js";

export const paymentFix = "Add a payment method in Meta Billing";
export const appLiveFix = "Confirm the app is Live in the App Dashboard";
export const instagramFix = "Link the selected professional Instagram account to this Facebook Page in Meta Business Settings";
// Paused image advertising and Page-linked identity discovery; organic publishing is separate.
export const pausedAdScopes = ["ads_read", "ads_management", "pages_show_list", "pages_read_engagement", "instagram_basic"] as const;
export const setupCheckInput = z.strictObject({ pageId: vendorIdSchema.optional().describe("Facebook Page ID to check alongside the selected ad account.") });
export interface SetupCheck { id: "token" | "account" | "payment" | "page" | "instagram" | "permissions" | "app_live"; status: "pass" | "blocked" | "unknown"; fix: string }
export interface SetupReport { checks: SetupCheck[] }
const accountStatusSchema = z.object({ account_status: z.literal([1, 2]) });
const pageSchema = z.object({ id: vendorIdSchema, instagram_business_account: z.object({ id: vendorIdSchema }).nullish() });
const pagesSchema = z.object({ data: z.array(z.object({ id: vendorIdSchema })).max(100), paging: z.object({ next: z.string().max(8192).optional() }).optional() });

/** Confirm active status independently of payment and discard the raw account response. */
export function checkAccountStatus(required: { input: unknown }): SetupCheck {
  const status = accountStatusSchema.safeParse(required.input).data?.account_status;
  if (status === 1) return { id: "account", status: "pass", fix: "" };
  if (status === 2) return { id: "account", status: "blocked", fix: "Review the disabled ad account in Meta Account Quality" };
  return { id: "account", status: "unknown", fix: "Check the ad account status in Meta Business Settings" };
}

/** Discard billing details; a refused/malformed field is unknown, an absent source is blocked. */
export function checkPayment(required: { input: unknown }): SetupCheck {
  const parsed = z.object({ funding_source: z.string().max(256).nullish() }).safeParse(required.input);
  if (!parsed.success) return { id: "payment", status: "unknown", fix: "Check the payment method in Meta Billing" };
  const funded = Boolean(parsed.data.funding_source && parsed.data.funding_source !== "0");
  return { id: "payment", status: funded ? "pass" : "blocked", fix: funded ? "" : paymentFix };
}

/** Only the selected Page's linked professional ID can become the advertising identity. */
export function checkInstagramLink(required: { input: unknown; expectedId?: string }): { check: SetupCheck; instagramUserId?: string } {
  const parsed = pageSchema.safeParse(required.input);
  if (!parsed.success) return { check: { id: "instagram", status: "unknown", fix: "Check this Page's Instagram link in Meta Business Settings" } };
  const id = parsed.data.instagram_business_account?.id;
  if (!id || (required.expectedId !== undefined && id !== required.expectedId)) return { check: { id: "instagram", status: "blocked", fix: instagramFix } };
  return { check: { id: "instagram", status: "pass", fix: "" }, instagramUserId: id };
}

/** Stateless, at most four bounded GETs; every result is fixed text, never raw vendor output.
 * The caller supplies the account binding, clock and deadline through the existing Graph call.
 */
export async function checkConnection(required: { call: InstagramGraphCall; accountId: string; pageId?: string; now: number }): Promise<Outcome<SetupReport>> {
  const token = await readTokenAccess({ call: required.call });
  const tokenChecks = tokenChecklist({ token, now: required.now });
  const account = await required.call({ method: "GET", path: `act_${required.accountId}`, parameters: { fields: "account_status,funding_source" } });
  const accountData = account.ok ? account.value : null;
  const accountCheck = checkAccountStatus({ input: accountData });
  const payment = checkPayment({ input: accountData });
  const page = await selectPage(required);
  const checks: SetupCheck[] = [...tokenChecks, accountCheck, payment, ...page, { id: "app_live", status: "unknown", fix: appLiveFix }];
  return { ok: true, value: { checks } };
}

/** An invalid/expired token blocks; an unavailable debug endpoint proves neither validity nor scopes. */
function tokenChecklist(required: { token: Awaited<ReturnType<typeof readTokenAccess>>; now: number }): SetupCheck[] {
  const { token, now } = required;
  if (!token.ok) return [{ id: "token", status: "unknown", fix: "Check token access or reconnect Meta using the secure connection card" },
    { id: "permissions", status: "unknown", fix: "Check the token permissions in Meta Business Settings" }];
  const expired = [token.value.expiresAt, token.value.dataAccessExpiresAt].some(time => time !== null && time !== 0 && time * 1000 <= now);
  const missing = pausedAdScopes.filter(scope => !token.value.scopes.includes(scope));
  return [{ id: "token", status: token.value.isValid && !expired ? "pass" : "blocked", fix: token.value.isValid && !expired ? "" : "Reconnect Meta using the secure connection card" },
    { id: "permissions", status: missing.length === 0 ? "pass" : "blocked", fix: missing.length === 0 ? "" : "Grant token permissions: " + missing.join(", ") }];
}

/** One Page-list read only when needed, then one direct read. Never follow pagination. */
async function selectPage(required: { call: InstagramGraphCall; pageId?: string }): Promise<SetupCheck[]> {
  let pageId = required.pageId;
  if (pageId === undefined) {
    const response = await required.call({ method: "GET", path: "me/accounts", parameters: { fields: "id", limit: "100" } });
    const pages = pagesSchema.safeParse(response.ok ? response.value : null);
    if (!pages.success) return unavailablePage({ status: "unknown", fix: "Select a Facebook Page in Meta Business Settings" });
    if (pages.data.paging?.next || pages.data.data.length !== 1) return unavailablePage({ status: "blocked", fix: "Select one Facebook Page with options.pageId" });
    pageId = pages.data.data[0].id;
  }
  const response = await required.call({ method: "GET", path: pageId, parameters: { fields: "id,instagram_business_account" } });
  const page = pageSchema.safeParse(response.ok ? response.value : null);
  if (!page.success) return unavailablePage({ status: "unknown", fix: "Check access to the selected Facebook Page" });
  if (page.data.id !== pageId) return unavailablePage({ status: "blocked", fix: "Select the Facebook Page assigned to this connection" });
  return [{ id: "page", status: "pass", fix: "" }, checkInstagramLink({ input: page.data }).check];
}
function unavailablePage(required: { status: SetupCheck["status"]; fix: string }): SetupCheck[] {
  return [{ id: "page", ...required }, { id: "instagram", status: "unknown", fix: "Select a Facebook Page before checking its Instagram link" }];
}
