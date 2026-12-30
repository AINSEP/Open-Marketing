import { browserRefusal } from "@open-marketing/contracts";
import type { BrowserAction, BrowserActReceipt, BrowserCommit, BrowserCondition, BrowserDriver, BrowserElement, BrowserLookRequest, CallContext, CallOptions, Outcome, PostingAccount } from "@open-marketing/contracts";
import type { BrowserAuditPort, BrowserDigest, BrowserFilesPort, BrowserUploadFile } from "./ports.js";
import { classifyCommit, isSecretField, labelMatches, originOf, supports, unattendedAllows } from "./rules.js";
import type { CommitClass } from "./rules.js";
import type { BrowserSettings } from "./schemas.js";
import { comparePostingAccount, needsPostingAccount, postingAccountRefusal, postingApprovalNeeded, type createPostingAccounts, type PostingReview } from "./posting-account.js";

export type TabState = { task?: string; origin: string | null; title?: string; sensitive: ReadonlySet<string>; controller: "agent" | "user"; dialog?: { message: string; fromCommit: boolean } };
export type Target = { settings: BrowserSettings; driver: BrowserDriver; tabs: Map<string, TabState>; task?: string; tabId: string; tab: TabState };
type UploadPlan = { paths: string[]; readBeforeReply: boolean };
type ActInput = { context: CallContext; operationId: string; tabId: string; action: BrowserAction; expect?: BrowserCondition; protectResult?: true; allowOrdinarySubmit?: boolean };
type CommitInput = { context: CallContext; request: BrowserCommit; allowPayment?: boolean };
/** Called once, just before the driver receives the action. A refusal without this call sent nothing. */
type Sending = { onSending?: () => void };
type Dependencies = {
  audit: BrowserAuditPort; files: BrowserFilesPort; digest: BrowserDigest;
  postingAccounts: ReturnType<typeof createPostingAccounts>;
  guarded<T>(input: { work: (options: CallOptions) => Promise<Outcome<T>> }, options?: CallOptions): Promise<Outcome<T>>;
  openTarget(input: { context: CallContext; tabId: string; write: boolean }, options: CallOptions): Promise<Outcome<Target>>;
};

function ok<T>(required: { value: T }): Outcome<T> { return { ok: true, value: required.value }; }

export function createBrowserActions(required: Dependencies) {
  /** A `value` condition on a secret field would let the agent guess the secret one try at a time. */
  async function refuseSecretProbe(input: { target: Target; request: BrowserLookRequest }, options: CallOptions): Promise<Outcome<CommitClass>> {
    const { request } = input;
    const condition = request.op === "wait" ? request.until : request.op === "verify" ? request.condition : undefined;
    return condition?.kind === "value" ? refuseSecrets({ target: input.target, refs: [condition.ref] }, options) : ok({ value: "none" });
  }

  async function readElement(input: { target: Target; ref: string; live?: true }, options: CallOptions): Promise<Outcome<BrowserElement>> {
    const read = await input.target.driver.look({ op: "element", tabId: input.target.tabId, ref: input.ref, ...(input.live ? { live: true } : {}) }, options);
    if (!read.ok) return read;
    return read.value.op === "element" ? ok({ value: read.value.element }) : browserRefusal({ reason: "stale_ref" });
  }

  async function refuseSecrets(input: { target: Target; refs: readonly string[] }, options: CallOptions): Promise<Outcome<CommitClass>> {
    for (const ref of input.refs) {
      const element = await readElement({ target: input.target, ref }, options);
      if (!element.ok) return element;
      if (isSecretField({ element: element.value })) return browserRefusal({ reason: "sensitive_field" });
    }
    return ok({ value: "none" });
  }

  /** Reads the target once: secret fields refuse typing, and the commit class is computed. */
  async function preflight(input: { target: Target; action: BrowserAction; strictSubmit: boolean }, options: CallOptions): Promise<Outcome<CommitClass>> {
    const { action, target: t } = input;
    if (action.kind === "type") return refuseSecrets({ target: t, refs: [action.ref] }, options);
    if (action.kind === "fill_form") return checkForm({ target: t, action, strictSubmit: input.strictSubmit }, options);
    if (action.kind === "dialog") return ok({ value: t.tab.dialog?.fromCommit ? "none" : classifyCommit({ action, dialogMessage: t.tab.dialog?.message }) });
    const targeted = action.kind === "click" || action.kind === "press" || action.kind === "download" || action.kind === "check";
    if (!targeted || !action.ref) return ok({ value: classifyCommit({ action }) });
    return classifyTarget({ target: t, action, ref: action.ref, strictSubmit: input.strictSubmit }, options);
  }

  async function classifyTarget(input: { target: Target; action: BrowserAction; ref: string; strictSubmit: boolean }, options: CallOptions): Promise<Outcome<CommitClass>> {
    const element = await readElement({ target: input.target, ref: input.ref }, options);
    return element.ok ? ok({ value: classifyCommit({ action: input.action, element: element.value, strictSubmit: input.strictSubmit }) }) : element;
  }

  /** Secret fields refuse typing; each checkbox in the form is judged like a `check` of its own. */
  async function checkForm(input: { target: Target; action: Extract<BrowserAction, { kind: "fill_form" }>; strictSubmit: boolean }, options: CallOptions): Promise<Outcome<CommitClass>> {
    const { target, action, strictSubmit } = input;
    const secrets = await refuseSecrets({ target, refs: action.fields.filter(f => f.text !== undefined).map(f => f.ref) }, options);
    if (!secrets.ok) return secrets;
    for (const { ref, checked } of action.fields) {
      if (checked === undefined) continue;
      const result = await classifyTarget({ target, action: { kind: "check", ref, checked }, ref, strictSubmit }, options);
      if (!result.ok || result.value !== "none") return result;
    }
    return secrets;
  }

  function actRefusal(input: { commitClass: CommitClass; allowOrdinarySubmit?: boolean }): Outcome<never> | null {
    if (input.commitClass === "pay" && !input.allowOrdinarySubmit) return browserRefusal({ reason: "needs_user", detail: "payments are completed by the user" });
    return input.commitClass !== "none" ? browserRefusal({ reason: "commit_required" }) : null;
  }

  /** Keep staged IDs on the action. Dispatch releases local copies on refusal or after drivers that read bytes before replying. */
  async function localFiles(input: { context: CallContext; target: Target; action: BrowserAction; copies: BrowserUploadFile[] }, options: CallOptions): Promise<Outcome<UploadPlan | undefined>> {
    if (input.action.kind !== "upload") return ok({ value: undefined });
    const capabilities = input.target.driver.capabilities({});
    const media = input.action.files.filter(file => "mediaId" in file);
    if (capabilities.upload === "user_staged") {
      return media.length ? browserRefusal({ reason: "needs_user", detail: "attach the file in the browser" }) : ok({ value: undefined });
    }
    const staged = media.length !== input.action.files.length;
    if (staged && !capabilities.stagedUploads) return browserRefusal({ reason: "unsupported", detail: "this browser uploads media library files" });
    if (!media.length) return ok({ value: undefined });
    if (staged) return browserRefusal({ reason: "unsupported", detail: "Upload Media files and sidebar files in separate calls." });
    return stageFiles({ context: input.context, media, copies: input.copies, readBeforeReply: capabilities.uploadsReadBeforeReply === true }, options);
  }

  async function stageFiles(input: { context: CallContext; media: readonly { mediaId: string }[]; copies: BrowserUploadFile[]; readBeforeReply: boolean }, options: CallOptions): Promise<Outcome<UploadPlan>> {
    for (const { mediaId } of input.media) {
      const copy = await required.files.localPath({ context: input.context, mediaId }, options);
      if (!copy.ok) return copy;
      input.copies.push(copy.value);
    }
    return ok({ value: { paths: input.copies.map(copy => copy.path), readBeforeReply: input.readBeforeReply } });
  }

  async function confirm(input: { target: Target; receipt: BrowserActReceipt; condition?: BrowserCondition }, options: CallOptions): Promise<BrowserActReceipt> {
    if (!input.condition || input.receipt.status !== "sent") return input.receipt;
    const waited = await input.target.driver.look({ op: "wait", tabId: input.target.tabId, until: input.condition, timeoutMs: 8000 }, options);
    const passed = waited.ok && waited.value.op === "wait" && waited.value.passed;
    return passed ? { ...input.receipt, status: "confirmed" } : input.receipt;
  }

  function afterAct(input: { target: Target; action: BrowserAction; receipt: BrowserActReceipt; fromCommit: boolean }): void {
    const { tab } = input.target;
    const { observed } = input.receipt;
    tab.sensitive = new Set(); // refs are stale after any action
    if (observed.url) tab.origin = originOf({ url: observed.url });
    if (observed.dialog) tab.dialog = { message: observed.dialog.message, fromCommit: input.fromCommit };
    else if (input.action.kind === "dialog") tab.dialog = undefined;
    const child = observed.newTabId;
    if (child && !input.target.tabs.has(child)) input.target.tabs.set(child, { task: input.target.task ?? tab.task, origin: null, sensitive: new Set(), controller: "agent" });
  }

  type DispatchInput = ActInput & { target: Target; fromCommit: boolean; posting?: { ref: string; origin: string; expected: PostingAccount } } & Sending;

  function shouldReleaseCopies(input: { outcome: Outcome<BrowserActReceipt>; plan: UploadPlan | undefined }): boolean {
    if (!input.outcome.ok) return true;
    const { status } = input.outcome.value;
    return (status === "sent" || status === "confirmed") && input.plan?.readBeforeReply === true;
  }

  /** Audit intent before sending. Unknown outcomes are reported, never retried.
   * Capture the read guarantee while staging because the driver may disconnect after replying. */
  async function dispatch(input: DispatchInput, options: CallOptions): Promise<Outcome<BrowserActReceipt>> {
    const copies: BrowserUploadFile[] = [];
    let releaseCopies = true;
    try {
      const files = await localFiles({ ...input, copies }, options);
      if (!files.ok) return files;
      const digest = required.digest({ value: { tabId: input.tabId, action: input.action } });
      const references = ["site:" + (input.target.tab.origin ?? "unknown"), "browser:" + (input.fromCommit ? "commit" : "act"), "action:" + input.action.kind];
      const intent = await required.audit.record({ context: input.context, operationId: input.operationId, phase: "intent", digest, references }, options);
      if (!intent.ok) return intent;
      const checked = await recheckPosting(input, options);
      if (checked.ok) input.onSending?.();
      // A driver throw or unknown receipt may still leave the browser reading the copy.
      releaseCopies = !checked.ok;
      const sent = checked.ok ? await input.target.driver.act({ tabId: input.tabId, action: input.action, localFiles: files.value?.paths, protectResult: input.protectResult }, options) : checked;
      releaseCopies = shouldReleaseCopies({ outcome: sent, plan: files.value });
      const receipt = sent.ok ? ok({ value: await confirm({ target: input.target, receipt: sent.value, condition: input.expect }, options) }) : sent;
      await required.audit.record({ context: input.context, operationId: input.operationId, phase: "outcome", digest,
        references: [...references, "receipt:" + (receipt.ok ? receipt.value.status : receipt.error.code)] }, options);
      if (receipt.ok) afterAct({ ...input, receipt: receipt.value });
      return receipt;
    } finally {
      if (releaseCopies && copies.length) await Promise.allSettled(copies.map(async copy => copy.release({})));
    }
  }

  /** The signed-in account as the page shows it now; null when the element cannot name an account.
   * Reads the address from the tab list: a snapshot would replace the refs that the agent is about to use. */
  async function readPostingAccount({ target, ref, origin }: { target: Target; ref: string; origin: string }, options: CallOptions): Promise<Outcome<PostingAccount | null>> {
    const open = await target.driver.tabs({ op: "list" }, options);
    if (!open.ok) return open;
    const tab = open.value.tabs.find(item => item.tabId === target.tabId);
    if (!tab) return browserRefusal({ reason: "tab_gone" });
    if (originOf({ url: tab.url }) !== origin) return browserRefusal({ reason: "stale_ref", detail: "the tab moved to another site; take a new snapshot" });
    const found = await readElement({ target, ref, live: true }, options);
    if (!found.ok) return found;
    if (found.value.frameOrigin !== origin || isSecretField({ element: found.value })) return ok({ value: null });
    return ok({ value: { handle: found.value.name, label: found.value.name } });
  }

  async function recheckPosting({ context, target, posting }: { context: CallContext; target: Target; posting?: { ref: string; origin: string; expected: PostingAccount } }, options: CallOptions): Promise<Outcome<unknown>> {
    if (!posting) return ok({ value: undefined });
    const observed = await readPostingAccount({ target, ...posting }, options);
    if (!observed.ok) return observed;
    const approved = comparePostingAccount({ ...posting, observed: observed.value });
    if (!approved.ok) return approved;
    const current = await required.postingAccounts.check({ context, origin: posting.origin, observed: observed.value }, options);
    return current.ok && !current.value.expected ? postingApprovalNeeded : current;
  }

  /** om_browser_act (ordinary actions). Commit-class targets go to om_browser_commit; payments go to the user. */
  function act(input: ActInput, options?: CallOptions): Promise<Outcome<BrowserActReceipt>> {
    if (!unattendedAllows({ context: input.context, tool: "act", op: input.action.kind })) return Promise.resolve(browserRefusal({ reason: "attended_only" }));
    return required.guarded({ work: async call => {
      const opened = await required.openTarget({ context: input.context, tabId: input.tabId, write: true }, call);
      if (!opened.ok) return opened;
      if (!supports({ capabilities: opened.value.driver.capabilities({}), kind: input.action.kind })) return browserRefusal({ reason: "unsupported" });
      const checked = await preflight({ target: opened.value, action: input.action, strictSubmit: !input.allowOrdinarySubmit }, call);
      if (!checked.ok) return checked;
      return actRefusal({ commitClass: checked.value, allowOrdinarySubmit: input.allowOrdinarySubmit }) ?? dispatch({ ...input, target: opened.value, fromCommit: false }, call);
    } }, options);
  }

  /** A dialog commit's label must be the open dialog's message, which the core saw in the receipt that opened it. */
  function verifyDialog(input: { tab: TabState; request: BrowserCommit; action: Extract<BrowserAction, { kind: "dialog" }> }): Outcome<CommitClass> {
    const dialogMessage = input.tab.dialog?.message;
    if (dialogMessage === undefined) return browserRefusal({ reason: "label_mismatch", detail: "no dialog text is known for this tab" });
    if (!labelMatches({ label: input.request.label, name: dialogMessage })) return browserRefusal({ reason: "label_mismatch" });
    return ok({ value: classifyCommit({ action: input.action, dialogMessage }) });
  }

  async function verifyCommit(input: { target: Target; request: BrowserCommit }, options: CallOptions): Promise<Outcome<CommitClass>> {
    const { action } = input.request;
    if (!supports({ capabilities: input.target.driver.capabilities({}), kind: action.kind })) return browserRefusal({ reason: "unsupported" });
    if (action.kind === "script") return ok({ value: "none" });
    if (action.kind === "dialog") return verifyDialog({ tab: input.target.tab, request: input.request, action });
    if (!action.ref) return browserRefusal({ reason: "label_mismatch", detail: "a commit needs the target ref" });
    const element = await readElement({ target: input.target, ref: action.ref }, options);
    if (!element.ok) return element;
    if (!labelMatches({ label: input.request.label, name: element.value.name })) return browserRefusal({ reason: "label_mismatch" });
    return ok({ value: classifyCommit({ action, element: element.value }) });
  }

  async function openCommit(input: CommitInput, options: CallOptions): Promise<Outcome<Target>> {
    if (input.context.principal.kind === "service") return browserRefusal({ reason: "attended_only" });
    const opened = await required.openTarget({ context: input.context, tabId: input.request.tabId, write: true }, options);
    if (!opened.ok) return opened;
    const protectedResult = input.request.kind === "credential";
    if (protectedResult && !opened.value.driver.captureCredential) return browserRefusal({ reason: "unsupported" });
    if (protectedResult && (input.request.action.kind !== "click" || input.request.expect)) return browserRefusal({ reason: "commit_required", detail: "credential creation needs a click without a page read" });
    const checked = await verifyCommit({ target: opened.value, request: input.request }, options);
    if (!checked.ok) return checked;
    if (checked.value !== "pay") return opened;
    return input.allowPayment && input.request.kind === "spend" ? opened
      : browserRefusal({ reason: "needs_user", detail: "use a reviewed spend action or hand off payment credentials" });
  }

  async function reviewPosting(input: CommitInput & { target: Target; origin: string }, options: CallOptions): Promise<Outcome<PostingReview>> {
    const expected = await required.postingAccounts.expected(input, options);
    if (!expected.ok) return expected;
    const ref = input.request.posting?.accountRef;
    if (!ref) return postingAccountRefusal({ origin: input.origin, expected: expected.value });
    const observed = await readPostingAccount({ ...input, ref }, options);
    return observed.ok ? comparePostingAccount({ ...input, observed: observed.value, expected: expected.value }) : observed;
  }

  /** Verify the commit target and read the signed-in account before showing the card. */
  function checkCommit(input: CommitInput, options?: CallOptions): Promise<Outcome<{ origin: string | null; posting?: PostingReview }>> {
    return required.guarded({ work: async call => {
      const checked = await openCommit(input, call);
      if (!checked.ok) return checked;
      const origin = checked.value.tab.origin;
      if (!needsPostingAccount(input)) return ok({ value: { origin } });
      if (!origin) return postingApprovalNeeded;
      const posting = await reviewPosting({ ...input, target: checked.value, origin }, call);
      return posting.ok ? ok({ value: { origin, posting: posting.value } }) : posting;
    } }, options);
  }

  async function confirmPosting(input: CommitInput & { posting?: PostingReview }, options: CallOptions): Promise<Outcome<{ ref: string; origin: string; expected: PostingAccount } | undefined>> {
    if (!needsPostingAccount(input)) return ok({ value: undefined });
    if (!input.posting || !input.request.posting) return postingApprovalNeeded;
    const confirmed = await required.postingAccounts.confirm({ context: input.context, review: input.posting }, options);
    if (!confirmed.ok) return confirmed;
    const { origin, expected } = confirmed.value;
    return expected ? ok({ value: { ref: input.request.posting.accountRef, origin, expected } }) : postingApprovalNeeded;
  }

  /** om_browser_commit rechecks the account immediately before the driver sends the click. */
  function commit(input: CommitInput & Sending & { operationId: string; posting?: PostingReview }, options?: CallOptions): Promise<Outcome<BrowserActReceipt>> {
    return required.guarded({ work: async call => {
      const checked = await openCommit(input, call);
      if (!checked.ok) return checked;
      const posting = await confirmPosting(input, call);
      if (!posting.ok) return posting;
      const { request } = input;
      return dispatch({ context: input.context, operationId: input.operationId, tabId: request.tabId, action: request.action, expect: request.expect,
        target: checked.value, fromCommit: true, posting: posting.value, onSending: input.onSending, ...(request.kind === "credential" ? { protectResult: true } : {}) }, call);
    } }, options);
  }

  return { act, checkCommit, commit, refuseSecretProbe };
}
