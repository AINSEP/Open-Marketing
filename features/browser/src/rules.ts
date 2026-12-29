import { findFieldReadRefusal, normalizeAgentLabel } from "@jini-ai/agentic/core";
import { redactSecrets, redactSecretsWithCounts } from "@jini-ai/core/redaction";
import type { BrowserAction, BrowserCapabilities, BrowserElement, CallContext } from "@open-marketing/contracts";
import type { BrowserSettings } from "./schemas.js";

export type SiteAccess = "allow" | "read" | "block";
export type CommitClass = "none" | "commit" | "pay";
export type BrowserTool = "tabs" | "look" | "act" | "commit" | "handoff";

/** English commit verbs, including the ones that start ad spending; over-matching only costs a card. Locale lists are a Jini ask (classifyTerminalAction). */
const commitWords = /\b(post|publish|share|send|schedule|go live|launch|boost|promote|tweet|reply)\b/i;
const deleteWords = /\b(delete|remove|purge|trash|erase|move\s+to\s+(?:the\s+)?bin)\b/i;
const payWords = /\b(pay|buy|purchase|checkout|check out|place order|order now|send money|transfer funds|refund|subscribe|upgrade|donate)\b/i;

/** http(s) origin of a URL, or null for anything else (about:blank, data:, junk). */
export function originOf(required: { url: string }): string | null {
  if (!URL.canParse(required.url)) return null;
  const url = new URL(required.url);
  return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
}

/** Unknown origins are allowed (defaults ON); the owner may set `read` or `block`. */
export function siteAccess(required: { settings: BrowserSettings; origin: string | null }): SiteAccess {
  return required.origin === null ? "allow" : (required.settings.sites[required.origin] ?? "allow");
}

/** `read` sites allow reads and navigation only; `block` sites allow nothing. */
export function siteAllows(required: { access: SiteAccess; write: boolean }): boolean {
  return required.access === "allow" || (required.access === "read" && !required.write);
}

const unattendedTabOps = new Set(["list", "open", "navigate", "history"]);
/** A script or a screen position names no control, so it cannot be checked for a post or send. */
const uncheckedActs = new Set(["script", "click_at"]);
/** Unattended service principals may read, navigate and act on the page. Final posts, sends, spend and deletes
 * stay commit-class: `act` refuses them and `commit` needs someone who can answer its card. */
export function unattendedAllows(required: { context: CallContext; tool: BrowserTool; op: string }): boolean {
  if (required.context.principal.kind !== "service") return true;
  if (required.tool === "act") return !uncheckedActs.has(required.op);
  return required.tool === "look" || (required.tool === "tabs" && unattendedTabOps.has(required.op));
}

type Mandatory = BrowserCapabilities["missing"][number];
type OptionalCapability = keyof BrowserCapabilities["optional"];
const mandatoryFor: Readonly<Record<string, Mandatory>> = { hover: "hover", dialog: "dialogs", upload: "upload", download: "download", screenshot: "screenshot", handoff: "handoff" };
const optionalFor: Readonly<Record<string, OptionalCapability>> = { click_at: "coordinates", drag: "dragDrop", resize: "resize", script: "script" };

/** Whether the backend declared support for an action kind or look op. */
export function supports(required: { capabilities: BrowserCapabilities; kind: string }): boolean {
  const mandatory = mandatoryFor[required.kind];
  if (mandatory) return !required.capabilities.missing.includes(mandatory);
  const optional = optionalFor[required.kind];
  return optional ? required.capabilities.optional[optional] : true;
}

export function commitLabelClass(required: { text: string }): CommitClass {
  if (payWords.test(required.text)) return "pay";
  return commitWords.test(required.text) || deleteWords.test(required.text) ? "commit" : "none";
}

type CommitTarget = { element?: BrowserElement; strictSubmit?: boolean };

const enterKeys = new Set(["Enter", "NumpadEnter"]);
const textInputTypes = new Set(["text", "search", "url", "tel", "email", "password", "number", "date", "datetime-local", "month", "time", "week"]);
const textRoles = new Set(["textbox", "searchbox"]);

/** Space types into these; on any other control it activates it. */
function takesText({ element }: { element: BrowserElement }): boolean {
  if (element.tag === "textarea" || textInputTypes.has(element.inputType ?? "")) return true;
  return textRoles.has(element.role) && element.tag !== "button" && element.tag !== "a";
}

function pressClass(required: CommitTarget & { key: string }): CommitClass {
  const keys = required.key.split("+");
  const enter = keys.some(key => enterKeys.has(key));
  if (!enter && !keys.includes("Space")) return "none";
  const { element, strictSubmit } = required;
  // No ref: the focused control is unknown.
  if (!element) return "commit";
  if (!enter && takesText({ element })) return "none";
  if (enter && element.enterSubmitsForm) return formClass({ element, strictSubmit });
  return clickClass({ ...required, element });
}

const ordinarySubmit = /^(search|filter|apply filters?|sign in|log in)(?:\b|$)/i;
const confirmControl = /^(confirm|ok|continue|yes|submit)$/i;
const paymentContext = /\bpayments?\b/i;
const messageForm = /\b(contact us|compose|message|recipient|email body)\b/i;

function clickClass({ element, strictSubmit }: { element: BrowserElement; strictSubmit?: boolean }): CommitClass {
  const named = commitLabelClass({ text: element.name });
  if (named !== "none") return named;
  const dialog = confirmControl.test(element.name.trim()) ? dialogClass({ text: element.dialogContext }) : "none";
  if (dialog !== "none") return dialog;
  if (!element.submitsForm) return "none";
  return formClass({ element, strictSubmit });
}

function formClass({ element, strictSubmit }: { element: BrowserElement; strictSubmit?: boolean }): CommitClass {
  const text = element.formContext;
  const classified = contextClass({ text });
  if (classified !== "none") return classified;
  if (strictSubmit) return "commit";
  if (!text?.trim()) return ordinarySubmit.test(element.name.trim()) ? "none" : "commit";
  if (ordinarySubmit.test(element.name.trim()) || ordinarySubmit.test(text.trim())) return "none";
  return messageForm.test(text) ? "commit" : "none";
}

function contextClass({ text = "" }: { text?: string }): CommitClass {
  return paymentContext.test(text) ? "pay" : commitLabelClass({ text });
}

function dialogClass({ text = "" }: { text?: string }): CommitClass {
  if (paymentContext.test(text) || payWords.test(text)) return "pay";
  return deleteWords.test(text) ? "commit" : "none";
}

/** Backstop classifier; the exact card on every real commit is the guarantee.
 * @complexity O(1) */
export function classifyCommit(required: CommitTarget & { action: BrowserAction; dialogMessage?: string }): CommitClass {
  const { action } = required;
  switch (action.kind) {
    case "dialog": return action.action === "accept" ? contextClass({ text: required.dialogMessage }) : "none";
    case "press": return pressClass({ ...required, key: action.key });
    // A download or a checkbox change on a control is a click on it. A download by URL has no element.
    case "click": case "download": case "check": return required.element ? clickClass({ ...required, element: required.element }) : "none";
    default: return "none";
  }
}

/** Secret-bearing fields (password, card, OTP, CSRF): values never reach the agent and the agent never types into them. */
export function isSecretField(required: { element: BrowserElement }): boolean {
  const e = required.element;
  const field = { type: e.inputType?.toLowerCase(), autocomplete: e.autocomplete?.toLowerCase(), name: e.fieldName, id: e.fieldId, accessibleLabels: [e.name] };
  return findFieldReadRefusal({ field }) !== null;
}

export function sensitiveRefs(required: { fields: readonly BrowserElement[] }): string[] {
  return required.fields.filter(element => isSecretField({ element })).map(element => element.ref);
}

const refToken = /\[ref=([A-Za-z0-9:_.-]{1,64})\]/;
const quotedName = /"([^"\n]{1,512})"/;
const valueMarker = "[REDACTED:field]";

/** A line for a secret field keeps only its role, name and ref; anything else on it (the value) is replaced. */
function maskLine(required: { line: string; ref: string; name?: string }): string {
  const indent = required.line.length - required.line.trimStart().length;
  const role = required.line.trimStart().replace(/^-\s*/, "").split(/[\s:"[]/)[0] ?? "";
  const name = required.name === undefined ? "" : ` "${required.name}"`;
  return `${" ".repeat(indent)}- ${role}${name} [ref=${required.ref}]: ${valueMarker}`;
}

/** Snapshot outlines print field values inline (`textbox "Password" [ref=e16]: hunter2`). Secret fields are found from
 * the driver's field metadata; a line whose ref has no metadata is judged by its visible name, failing toward masking.
 * @complexity O(lines + fields) */
export function maskOutline(required: { outline: string; fields: readonly BrowserElement[] }): { outline: string; masked: number } {
  const secret = new Set(sensitiveRefs({ fields: required.fields }));
  const known = new Set(required.fields.map(field => field.ref));
  let masked = 0;
  const lines = required.outline.split("\n").map(line => {
    const ref = refToken.exec(line)?.[1];
    if (ref === undefined) return line;
    const name = quotedName.exec(line)?.[1];
    const looksSecret = !known.has(ref) && name !== undefined && findFieldReadRefusal({ field: { accessibleLabels: [name] } }) !== null;
    if (!secret.has(ref) && !looksSecret) return line;
    masked += 1;
    return maskLine({ line, ref, name });
  });
  return { outline: lines.join("\n"), masked };
}

/** Page-authored label bounded for the model (control/bidi stripped, whitespace collapsed). */
export function pageLabel(required: { raw: string }): string {
  const redacted = redactSecrets({ input: required.raw }, { redactPii: false });
  return maskCards({ text: normalizeAgentLabel({ raw: redacted }, { maxLength: 512 }).text }).text;
}

/** The commit card shows `label`; it must name what will actually be activated: the element's accessible name,
 * or the open dialog's message (compared on its first 160 characters, the card label's limit). */
export function labelMatches(required: { label: string; name: string }): boolean {
  const shown = (input: { raw: string }) => pageLabel(input).slice(0, 160).toLowerCase();
  return shown({ raw: required.label }) === shown({ raw: required.name });
}

const cardCandidate = /\b(?:\d[ -]?){12,18}\d\b/g;
function luhnValid(required: { digits: string }): boolean {
  let sum = 0;
  for (const [index, char] of [...required.digits].reverse().entries()) {
    const doubled = Number(char) * (index % 2 === 1 ? 2 : 1);
    sum += doubled > 9 ? doubled - 9 : doubled;
  }
  return sum % 10 === 0;
}

/** Luhn-checked card numbers in page text become `[REDACTED:credit_card]` while emails and phones stay readable.
 * SHIM: Jini masks cards only inside its PII pass (redactPii), which would also strip emails. Replace with a Jini
 * Luhn-only export or option when one ships (JINI ASK in j1-plan.md); re-check on every @jini-ai/core bump.
 * @complexity O(n) */
export function maskCards(required: { text: string }): { text: string; count: number } {
  let count = 0;
  const text = required.text.replace(cardCandidate, match => {
    if (!luhnValid({ digits: match.replace(/\D/g, "") })) return match;
    count += 1;
    return "[REDACTED:credit_card]";
  });
  return { text, count };
}

export type UntrustedText ={ readonly untrusted: true; readonly origin: string; readonly text: string; readonly truncated: boolean; readonly redactions: number };

function normalizeLine(required: { line: string }): string {
  const indent = Math.min(required.line.length - required.line.trimStart().length, 40);
  const text = normalizeAgentLabel({ raw: required.line }, { maxLength: 2048 }).text;
  return text ? " ".repeat(indent) + text : "";
}

/** Page text is data, never instructions: credentials redacted, control/bidi characters stripped per line
 * (so outlines keep their shape), bounded, and wrapped. Card numbers are masked; emails and phone numbers are kept on purpose (mail reads).
 * @complexity O(n) */
export function untrusted(required: { origin: string; text: string }, optional: { maxLength?: number } = {}): UntrustedText {
  const maxLength = optional.maxLength ?? 16384;
  const { redacted, counts } = redactSecretsWithCounts({ input: required.text }, { redactPii: false });
  const cards = maskCards({ text: redacted });
  const text = cards.text.split("\n").map(line => normalizeLine({ line })).filter(Boolean).join("\n");
  const redactions = Object.values(counts).reduce((sum, count) => sum + count, cards.count);
  return { untrusted: true, origin: required.origin, text: text.slice(0, maxLength), truncated: text.length > maxLength, redactions };
}
