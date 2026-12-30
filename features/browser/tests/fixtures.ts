import { createHash } from "node:crypto";
import { canonicalJson } from "@jini-ai/core/records";
import type { BrowserCapabilities, BrowserElement, CallContext, Outcome } from "@open-marketing/contracts";
import { createBrowserService, createMemoryBrowserDriver, createMemoryBrowserSettings } from "../index.js";
import type { BrowserAuditPort, BrowserBackendsPort, BrowserFilesPort, BrowserSettings, FakePage } from "../index.js";
import { memoryPostingAccounts } from "./posting-account-suite.js";

export const context: CallContext = { scope: { ownerId: "owner", workspaceId: "workspace" }, principal: { kind: "owner", ownerId: "owner" }, correlationId: "correlation", traceId: "trace", runId: "run" };
export const agentContext: CallContext = { ...context, principal: { kind: "agent", agentInstanceId: "agent", runId: "run" } };
export const cronContext: CallContext = { ...context, principal: { kind: "service", serviceId: "cron" } };

export const composeUrl = "https://social.example/compose";
export function element(required: Partial<BrowserElement> & { ref: string; name: string }): BrowserElement {
  return { role: "button", tag: "button", submitsForm: false, frameOrigin: "https://social.example", disabled: false, ...required };
}
export const pages: Record<string, FakePage> = {
  [composeUrl]: { url: composeUrl, title: "Compose", text: "Write a post.\nReply to owner@example.com", values: { password: "hunter2-secret", card: "4242 4242 4242 4242", message: "draft" }, elements: [
    element({ ref: "message", name: "Message", role: "textbox", tag: "textarea" }),
    element({ ref: "password", name: "Password", role: "textbox", tag: "input", inputType: "password" }),
    element({ ref: "card", name: "Number", role: "textbox", tag: "input", autocomplete: "cc-number", fieldName: "f47" }),
    element({ ref: "post", name: "Post", submitsForm: true }),
    element({ ref: "account", name: "@Alice" }),
    element({ ref: "next", name: "Next" }),
    element({ ref: "remove", name: "Remove draft" }),
    element({ ref: "pay", name: "Pay now" }),
    element({ ref: "file", name: "Attach", role: "button", tag: "input", inputType: "file" }),
  ], onClick: { post: { navigate: "https://social.example/done" }, next: { dialog: "Delete this draft?" }, remove: { dialog: "Remove this draft?" } } },
  "https://social.example/done": { url: "https://social.example/done", title: "Done", text: "Posted", elements: [] },
  "https://blocked.example/": { url: "https://blocked.example/", title: "Blocked", text: "secret", elements: [] },
};

export function value<T>(outcome: Outcome<T>): T {
  if (!outcome.ok) throw new Error(outcome.error.message);
  return outcome.value;
}
export function message(outcome: Outcome<unknown>): string { return outcome.ok ? "ok" : outcome.error.message; }

/** Service over the memory driver and structural doubles for audit, files and backends. */
export function setup(optional: { settings?: Partial<BrowserSettings>; capabilities?: Partial<BrowserCapabilities>;
  taskForRun?: Readonly<Record<string, string>>; allowSharedTabs?: boolean } = {}) {
  const driver = createMemoryBrowserDriver({ pages }, { capabilities: optional.capabilities });
  const settings = createMemoryBrowserSettings({ value: { backendPluginId: "memory", sites: {}, stopped: false, ...optional.settings } });
  const records: Parameters<BrowserAuditPort["record"]>[0][] = [];
  const failures = { intent: false };
  const audit: BrowserAuditPort = { async record(input) {
    if (failures.intent && input.phase === "intent") return { ok: false, error: { code: "unavailable", message: "audit down", retryable: true } };
    records.push(input);
    return { ok: true, value: undefined };
  } };
  const saved: { name: string; mime: string }[] = [];
  const released: string[] = [];
  const files: BrowserFilesPort = {
    async save(input) { saved.push({ name: input.name, mime: input.mime }); return { ok: true, value: { mediaId: "media-" + saved.length } }; },
    async localPath(input) { return { ok: true, value: { path: "/media/" + input.mediaId, async release() { released.push(input.mediaId); } } }; },
  };
  const backends: BrowserBackendsPort = { async resolve(input) {
    return input.backendId === "memory" ? { ok: true, value: driver } : { ok: false, error: { code: "unavailable", message: "no such backend", retryable: false } };
  } };
  const postingAccounts = memoryPostingAccounts();
  const service = createBrowserService({ backends, settings, postingAccounts, audit, files, digest: input => createHash("sha256").update(canonicalJson(input)).digest("hex"),
    allowSharedTabs: () => optional.allowSharedTabs ?? true,
    agentTask: ({ context }) => ({ ok: true, value: optional.taskForRun?.[context.runId ?? ""] ?? "conversation" }) });
  async function openTab(input: { url?: string; ctx?: CallContext } = {}): Promise<string> {
    const listed = value(await service.tabs({ context: input.ctx ?? agentContext, request: { op: "open", url: input.url ?? composeUrl } }));
    return listed.tabs[listed.tabs.length - 1]!.tabId;
  }
  /** Current ref for a fixture element name (refs change after every action). */
  async function ref(input: { tabId: string; name: string }): Promise<string> {
    const found = value(await service.look({ context: agentContext, request: { op: "find", tabId: input.tabId, query: input.name } }));
    if (found.op !== "find" || !found.matches[0]) throw new Error("no element " + input.name);
    return found.matches[0].ref;
  }
  return { driver, settings, postingAccounts, records, failures, audit, saved, released, service, openTab, ref };
}
