import { describe, expect, it, vi } from "vitest";
import type { BrowserLookRequest, CallContext } from "@open-marketing/contracts";
import { agentContext, composeUrl, context, cronContext, message, setup, value } from "./fixtures.js";

const click = (required: { ref: string }) => ({ kind: "click" as const, ref: required.ref, button: "left" as const });
const browserAgent = ({ runId }: { runId: string }): CallContext => ({ ...agentContext, runId,
  principal: { kind: "agent", agentInstanceId: "agent", runId } });

describe("browser service: reads", () => {
  it("wraps page text as untrusted, flags secret fields and keeps emails", async () => {
    const { service, openTab } = setup();
    const tabId = await openTab();
    const look = value(await service.look({ context: agentContext, request: { op: "snapshot", tabId, includeText: true } }));
    if (look.op !== "snapshot") throw new Error("expected snapshot");
    expect(look.text).toMatchObject({ untrusted: true, origin: "https://social.example" });
    expect(look.text?.text).toContain("owner@example.com");
    expect(look.outline.untrusted).toBe(true);
    expect(look.fields.filter(f => f.secret).map(f => f.name)).toEqual(["Password", "Number", "Attach"]); // file inputs hold host paths
  });
  it("masks secret field values in the outline and refuses value probes on them", async () => {
    const { service, openTab, ref } = setup();
    const tabId = await openTab();
    const look = value(await service.look({ context: agentContext, request: { op: "snapshot", tabId, includeText: false } }));
    if (look.op !== "snapshot") throw new Error("expected snapshot");
    expect(look.outline.text).not.toContain("hunter2-secret");
    expect(look.outline.text).not.toContain("4242");
    expect(look.outline.text).toContain('textbox "Number" [ref=2.card]: [REDACTED:field]');
    expect(look.outline.text).toMatch(/textbox "Password" \[ref=2\.password\]: \[REDACTED:field\]/);
    expect(look.outline.text).toContain(": draft");
    const password = await ref({ tabId, name: "Password" });
    const probe = { op: "verify" as const, tabId, condition: { kind: "value" as const, ref: password, value: "hunter2-secret" } };
    expect(message(await service.look({ context: agentContext, request: probe }))).toMatch(/^browser\.sensitive_field/);
  });
  it("masks secret fields in screenshots and saves them to the media library", async () => {
    const { service, driver, saved, openTab } = setup();
    const tabId = await openTab();
    await service.look({ context: agentContext, request: { op: "snapshot", tabId, includeText: false } });
    const seen: BrowserLookRequest[] = [];
    const look = driver.look.bind(driver);
    driver.look = async (request, options) => { seen.push(request); return look(request, options); };
    const shot = value(await service.look({ context: agentContext, request: { op: "screenshot", tabId, fullPage: false, mask: [] } }));
    expect(shot).toMatchObject({ op: "screenshot", mediaId: "media-1" });
    expect(saved).toHaveLength(1);
    expect(seen[0]?.op === "screenshot" && seen[0].mask.some(ref => ref.endsWith(".password"))).toBe(true);
  });
  it("ends a stalled look and aborts the backend call", async () => {
    const { service, driver, openTab } = setup();
    const tabId = await openTab();
    const signalSeen = Promise.withResolvers<AbortSignal>();
    const read = Promise.withResolvers<Awaited<ReturnType<typeof driver.look>>>();
    vi.spyOn(driver, "look").mockImplementation(async (_input, options) => {
      signalSeen.resolve(options!.signal!);
      return read.promise;
    });
    vi.useFakeTimers();
    try {
      const pending = service.look({ context: agentContext, request: { op: "snapshot", tabId, includeText: false } });
      const signal = await signalSeen.promise;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(message(await pending)).toContain("Try a fresh snapshot");
      expect(signal.aborted).toBe(true);
    } finally { read.resolve({ ok: false, error: { code: "cancelled", message: "Stopped", retryable: false } }); vi.useRealTimers(); }
  });
  it("needs a selected backend and a known tab", async () => {
    const none = setup({ settings: { backendPluginId: null } });
    expect(message(await none.service.tabs({ context: agentContext, request: { op: "list" } }))).toMatch(/^browser\.no_backend/);
    const { service } = setup();
    expect(message(await service.look({ context: agentContext, request: { op: "snapshot", tabId: "t9", includeText: false } }))).toMatch(/^browser\.tab_gone/);
  });
});

describe("browser service: cron rule", () => {
  it("lets crons open, navigate, read and click, and sends nothing without a card", async () => {
    const { service, openTab, ref, driver } = setup();
    const tabId = await openTab({ ctx: cronContext });
    expect((await service.look({ context: cronContext, request: { op: "snapshot", tabId, includeText: true } })).ok).toBe(true);
    expect((await service.tabs({ context: cronContext, request: { op: "navigate", tabId, url: "https://social.example/done" } })).ok).toBe(true);
    expect(message(await service.tabs({ context: cronContext, request: { op: "close", tabId } }))).toMatch(/^browser\.attended_only/);
    await service.tabs({ context: agentContext, request: { op: "navigate", tabId, url: composeUrl } });
    expect(message(await service.act({ context: cronContext, operationId: "post", tabId, action: click({ ref: await ref({ tabId, name: "Post" }) }) }))).toMatch(/^browser\.commit_required/);
    expect(message(await service.act({ context: cronContext, operationId: "remove", tabId, action: click({ ref: await ref({ tabId, name: "Remove draft" }) }) }))).toMatch(/^browser\.commit_required/);
    expect(message(await service.act({ context: cronContext, operationId: "pay", tabId, action: click({ ref: await ref({ tabId, name: "Pay now" }) }) }))).toMatch(/^browser\.needs_user/);
    expect(message(await service.act({ context: cronContext, operationId: "script", tabId, action: { kind: "script", source: "1" } }))).toMatch(/^browser\.attended_only/);
    expect(driver.calls.filter(call => call.startsWith("act:"))).toEqual([]);
    expect((await service.act({ context: cronContext, operationId: "op", tabId, action: click({ ref: await ref({ tabId, name: "Next" }) }) })).ok).toBe(true);
    expect(driver.calls.filter(call => call.startsWith("act:"))).toHaveLength(1);
    const next = await ref({ tabId, name: "Next" });
    expect(message(await service.commit({ context: cronContext, operationId: "op", request: { tabId, action: click({ ref: next }), kind: "submit", label: "Next", summary: "s" } }))).toMatch(/^browser\.attended_only/);
    expect(message(await service.handoff({ context: cronContext, request: { op: "request", tabId, reason: "sign_in" } }))).toMatch(/^browser\.attended_only/);
  });
});

describe("browser service: act guard", () => {
  it("sends commit-class targets to commit, payments to the user and secrets nowhere", async () => {
    const { service, openTab, ref, driver } = setup();
    const tabId = await openTab();
    expect(message(await service.act({ context: agentContext, operationId: "a", tabId, action: click({ ref: await ref({ tabId, name: "Post" }) }) }))).toMatch(/^browser\.commit_required/);
    expect(message(await service.act({ context: agentContext, operationId: "b", tabId, action: click({ ref: await ref({ tabId, name: "Pay now" }) }) }))).toMatch(/^browser\.needs_user/);
    expect(message(await service.act({ context: agentContext, operationId: "c", tabId, action: { kind: "type", ref: await ref({ tabId, name: "Password" }), text: "hunter2" } }))).toMatch(/^browser\.sensitive_field/);
    expect(driver.calls.filter(call => call.startsWith("act:"))).toEqual([]);
    expect(message(await service.act({ context: agentContext, operationId: "d", tabId, action: { kind: "press", key: "Enter" } }))).toMatch(/^browser\.commit_required/);
    expect((await service.act({ context: agentContext, operationId: "e", tabId, action: { kind: "script", source: "1" } })).ok).toBe(true);
  });
  it("sends every way of activating a commit control to commit", async () => {
    const { service, openTab, ref, driver } = setup();
    const tabId = await openTab();
    const actions = [
      async () => ({ kind: "download" as const, ref: await ref({ tabId, name: "Remove draft" }), pdf: false }),
      async () => ({ kind: "press" as const, ref: await ref({ tabId, name: "Remove draft" }), key: "Space" }),
      async () => ({ kind: "press" as const, key: "Space" }),
      async () => ({ kind: "check" as const, ref: await ref({ tabId, name: "Remove draft" }), checked: true }),
      async () => ({ kind: "fill_form" as const, fields: [{ ref: await ref({ tabId, name: "Message" }), text: "x" }, { ref: await ref({ tabId, name: "Remove draft" }), checked: true }] }),
    ];
    for (const action of actions)
      expect(message(await service.act({ context: agentContext, operationId: "a", tabId, action: await action() }))).toMatch(/^browser\.commit_required/);
    expect(driver.calls.filter(call => call.startsWith("act:"))).toEqual([]);
    expect((await service.act({ context: agentContext, operationId: "t", tabId, action: { kind: "press", ref: await ref({ tabId, name: "Message" }), key: "Space" } })).ok).toBe(true);
  });
  it("audits intent and outcome with references only, and confirms only when expect holds", async () => {
    const { service, openTab, ref, records } = setup();
    const tabId = await openTab();
    const field = await ref({ tabId, name: "Message" });
    const receipt = value(await service.act({ context: agentContext, operationId: "op-1", tabId, action: { kind: "type", ref: field, text: "private words" },
      expect: { kind: "text_present", text: "Write a post." } }));
    expect(receipt.status).toBe("confirmed");
    expect(records.map(r => r.phase)).toEqual(["intent", "outcome"]);
    expect(records[1]?.references).toEqual(["site:https://social.example", "browser:act", "action:type", "receipt:confirmed"]);
    expect(JSON.stringify(records)).not.toContain("private words");
  });
  it("fails closed when the intent audit fails and never upgrades unknown receipts", async () => {
    const { service, openTab, ref, failures, driver } = setup();
    const tabId = await openTab();
    const field = await ref({ tabId, name: "Message" });
    failures.intent = true;
    expect((await service.act({ context: agentContext, operationId: "op", tabId, action: { kind: "type", ref: field, text: "x" } })).ok).toBe(false);
    expect(driver.calls).not.toContain("act:type");
    failures.intent = false;
    driver.failNext({ reason: "unknown_receipt" });
    const receipt = value(await service.act({ context: agentContext, operationId: "op2", tabId, action: { kind: "type", ref: field, text: "x" }, expect: { kind: "text_present", text: "Write" } }));
    expect(receipt.status).toBe("unknown");
  });
  it("sends commit-like dialogs through commit with the dialog text as the label", async () => {
    const { service, openTab, ref, driver } = setup();
    const tabId = await openTab();
    value(await service.act({ context: agentContext, operationId: "n", tabId, action: click({ ref: await ref({ tabId, name: "Next" }) }) }));
    const accept = { kind: "dialog" as const, action: "accept" as const };
    expect(message(await service.act({ context: agentContext, operationId: "a", tabId, action: accept }))).toMatch(/^browser\.commit_required/);
    const request = { tabId, action: accept, kind: "delete" as const, label: "Delete this draft?", summary: "Delete the draft" };
    expect(message(await service.checkCommit({ context, request: { ...request, label: "OK" } }))).toMatch(/^browser\.label_mismatch/);
    expect(value(await service.checkCommit({ context, request }))).toEqual({ origin: "https://social.example" });
    value(await service.commit({ context, operationId: "c", request }));
    expect(driver.calls.filter(call => call === "act:dialog")).toHaveLength(1);
    expect(message(await service.commit({ context, operationId: "c2", request }))).toMatch(/^browser\.label_mismatch/);
  });
  it("accepts a dialog opened by an approved commit through act", async () => {
    const { service, openTab, ref } = setup();
    const tabId = await openTab();
    const remove = await ref({ tabId, name: "Remove draft" });
    value(await service.commit({ context, operationId: "c", request: { tabId, action: click({ ref: remove }), kind: "delete", label: "Remove draft", summary: "Remove the draft" } }));
    expect((await service.act({ context: agentContext, operationId: "a", tabId, action: { kind: "dialog", action: "accept" } })).ok).toBe(true);
  });
  it("resolves uploads by backend kind", async () => {
    const host = setup();
    const tabId = await host.openTab();
    const file = await host.ref({ tabId, name: "Attach" });
    expect((await host.service.act({ context: agentContext, operationId: "u", tabId, action: { kind: "upload", ref: file, files: [{ mediaId: "m1" }] } })).ok).toBe(true);
    expect(host.released).toEqual([]);
    const fileAgain = await host.ref({ tabId, name: "Attach" });
    expect(message(await host.service.act({ context: agentContext, operationId: "u2", tabId, action: { kind: "upload", ref: fileAgain, files: [{ stagedId: "s1" }] } }))).toMatch(/^browser\.unsupported/);
    const staged = setup({ capabilities: { upload: "user_staged" } });
    const stagedTab = await staged.openTab();
    const stagedFile = await staged.ref({ tabId: stagedTab, name: "Attach" });
    expect(message(await staged.service.act({ context: agentContext, operationId: "u3", tabId: stagedTab, action: { kind: "upload", ref: stagedFile, files: [{ mediaId: "m1" }] } }))).toMatch(/^browser\.needs_user/);
  });
  it("releases Media copies after reply only when the driver reads bytes before replying", async () => {
    const eager = setup({ capabilities: { uploadsReadBeforeReply: true } });
    const tabId = await eager.openTab();
    const file = await eager.ref({ tabId, name: "Attach" });
    const sent = value(await eager.service.act({ context: agentContext, operationId: "u-sent", tabId, action: { kind: "upload", ref: file, files: [{ mediaId: "m1" }] } }));
    expect(sent.status).toBe("sent");
    expect(eager.released).toEqual(["m1"]);

    const confirmedFile = await eager.ref({ tabId, name: "Attach" });
    const confirmed = value(await eager.service.act({ context: agentContext, operationId: "u-confirmed", tabId,
      action: { kind: "upload", ref: confirmedFile, files: [{ mediaId: "m2" }] }, expect: { kind: "text_present", text: "Write a post." } }));
    expect(confirmed.status).toBe("confirmed");
    expect(eager.released).toEqual(["m1", "m2"]);

    const unknownFile = await eager.ref({ tabId, name: "Attach" });
    eager.driver.failNext({ reason: "unknown_receipt" });
    const unknown = value(await eager.service.act({ context: agentContext, operationId: "u-unknown", tabId, action: { kind: "upload", ref: unknownFile, files: [{ mediaId: "m3" }] } }));
    expect(unknown.status).toBe("unknown");
    expect(eager.released).toEqual(["m1", "m2"]);

    const deferred = setup();
    const deferredTab = await deferred.openTab();
    const staleRef = await deferred.ref({ tabId: deferredTab, name: "Attach" });
    expect(value(await deferred.service.act({ context: agentContext, operationId: "u-keep", tabId: deferredTab, action: { kind: "upload", ref: staleRef, files: [{ mediaId: "m4" }] } })).status).toBe("sent");
    expect(deferred.released).toEqual([]);
    expect(message(await deferred.service.act({ context: agentContext, operationId: "u-stale", tabId: deferredTab, action: { kind: "upload", ref: staleRef, files: [{ mediaId: "m5" }] } }))).toMatch(/^browser\.stale_ref/);
    expect(deferred.released).toEqual(["m5"]);
  });
  it("releases a Media copy when audit refuses the upload", async () => {
    const host = setup({ capabilities: { stagedUploads: true } });
    const tabId = await host.openTab();
    const ref = await host.ref({ tabId, name: "Attach" });
    const act = vi.spyOn(host.driver, "act");
    host.failures.intent = true;
    const base = { context: agentContext, operationId: "upload", tabId };
    const mixed = await host.service.act({ ...base, action: { kind: "upload", ref, files: [{ mediaId: "m1" }, { stagedId: "s1" }] } });
    expect(message(mixed)).toContain("Upload Media files and sidebar files in separate calls.");
    expect(host.released).toEqual([]);
    const media = await host.service.act({ ...base, action: { kind: "upload", ref, files: [{ mediaId: "m1" }] } });
    expect(message(media)).toBe("audit down");
    expect(host.released).toEqual(["m1"]);
    expect(act).not.toHaveBeenCalled();
  });
  it("releases a completed upload even when the driver disconnects after replying", async () => {
    const host = setup({ capabilities: { uploadsReadBeforeReply: true } });
    const tabId = await host.openTab();
    const ref = await host.ref({ tabId, name: "Attach" });
    const act = host.driver.act.bind(host.driver);
    vi.spyOn(host.driver, "act").mockImplementationOnce(async (input, options) => {
      const receipt = await act(input, options);
      vi.spyOn(host.driver, "capabilities").mockImplementation(() => { throw new Error("Disconnected"); });
      return receipt;
    });
    const result = await host.service.act({ context: agentContext, operationId: "upload", tabId,
      action: { kind: "upload", ref, files: [{ mediaId: "copy" }] } });
    expect(value(result).status).toBe("sent");
    expect(host.released).toEqual(["copy"]);
  });
  it("releases staged media when audit throws before dispatch or after the driver has read it", async () => {
    const host = setup({ capabilities: { uploadsReadBeforeReply: true } });
    const tabId = await host.openTab();
    const audit = vi.spyOn(host.audit, "record");
    const act = vi.spyOn(host.driver, "act");
    const upload = async ({ mediaId }: { mediaId: string }) => host.service.act({
      context: agentContext, operationId: mediaId, tabId,
      action: { kind: "upload", ref: await host.ref({ tabId, name: "Attach" }), files: [{ mediaId }] },
    });

    audit.mockRejectedValueOnce(new Error("intent write failed"));
    await expect(upload({ mediaId: "before" })).rejects.toThrow("intent write failed");
    expect(act).not.toHaveBeenCalled();
    expect(host.released).toEqual(["before"]);

    audit.mockResolvedValueOnce({ ok: true, value: undefined }).mockRejectedValueOnce(new Error("outcome write failed"));
    await expect(upload({ mediaId: "after" })).rejects.toThrow("outcome write failed");
    expect(act).toHaveBeenCalledTimes(1);
    expect(host.released).toEqual(["before", "after"]);

    act.mockRejectedValueOnce(new Error("driver reply missing"));
    await expect(upload({ mediaId: "unknown" })).rejects.toThrow("driver reply missing");
    expect(host.released).toEqual(["before", "after"]);
  });
  it("refuses kinds the backend does not declare", async () => {
    const { service, openTab, ref } = setup({ capabilities: { missing: ["hover"] } });
    const tabId = await openTab();
    expect(message(await service.act({ context: agentContext, operationId: "h", tabId, action: { kind: "hover", ref: await ref({ tabId, name: "Next" }) } }))).toMatch(/^browser\.unsupported/);
  });
});

describe("browser service: commit", () => {
  it("verifies the card label against the target and refuses payments", async () => {
    const { service, openTab, ref } = setup();
    const tabId = await openTab();
    const post = await ref({ tabId, name: "Post" });
    const posting = { accountRef: await ref({ tabId, name: "@Alice" }), destination: "Feed", content: "Post the update", media: [] };
    const request = { tabId, action: click({ ref: post }), kind: "post" as const, label: "Delete", summary: "Post the update", posting };
    expect(message(await service.checkCommit({ context, request }))).toMatch(/^browser\.label_mismatch/);
    const review = value(await service.checkCommit({ context, request: { ...request, label: "Post" } }));
    expect(review).toMatchObject({ origin: "https://social.example", posting: { observed: { handle: "@Alice" }, expected: null } });
    expect(message(await service.commit({ context, operationId: "p", request: { ...request, action: click({ ref: await ref({ tabId, name: "Pay now" }) }), label: "Pay now" } }))).toMatch(/^browser\.needs_user/);
    const receipt = value(await service.commit({ context, operationId: "c", posting: review.posting,
      request: { ...request, label: "Post", expect: { kind: "url_contains", text: "/done" } } }));
    expect(receipt).toMatchObject({ status: "confirmed", observed: { navigated: true } });
  });
  it("requires a target ref and the script capability", async () => {
    const { service, openTab } = setup({ capabilities: { optional: { coordinates: false, profiles: false, script: false, devtools: false, dragDrop: false, resize: false, recording: false, batch: false } } });
    const tabId = await openTab();
    expect(message(await service.commit({ context, operationId: "s", request: { tabId, action: { kind: "script", source: "1" }, kind: "script", label: "Run", summary: "s" } }))).toMatch(/^browser\.unsupported/);
    expect(message(await service.commit({ context, operationId: "e", request: { tabId, action: { kind: "press", key: "Enter" }, kind: "submit", label: "Send", summary: "s" } }))).toMatch(/^browser\.label_mismatch/);
  });
});

describe("browser service: owner controls", () => {
  it("Stop-all latches, aborts and stops backends; only the owner resumes", async () => {
    const { service, openTab, driver, settings } = setup();
    await openTab();
    value(await service.stopAll({ context: agentContext }));
    expect(settings.current().stopped).toBe(true);
    expect(driver.calls).toContain("stop");
    expect(message(await service.tabs({ context: agentContext, request: { op: "list" } }))).toMatch(/^browser\.stopped/);
    expect(message(await service.resume({ context: agentContext }))).toMatch(/^browser\.owner_only/);
    expect(value(await service.resume({ context })).stopped).toBe(false);
    expect((await service.tabs({ context: agentContext, request: { op: "list" } })).ok).toBe(true);
  });
  it("keeps task tabs available across runs in one conversation but hidden from other chats", async () => {
    const { service, openTab } = setup({ taskForRun: { run: "first", later: "first", other: "second" } });
    const later = browserAgent({ runId: "later" });
    const other = browserAgent({ runId: "other" });
    const first = await openTab();
    value(await service.stopAll({ context }));
    value(await service.resume({ context }));
    const second = await openTab({ ctx: other });
    expect(value(await service.tabs({ context: other, request: { op: "list" } })).tabs.map(tab => tab.tabId)).toEqual([second]);
    expect(value(await service.state({ context: other })).tabs.map(tab => tab.tabId)).toEqual([second]);
    expect(message(await service.tabs({ context: other, request: { op: "switch", tabId: first } }))).toMatch(/^browser\.tab_gone/);
    expect(message(await service.look({ context: other, request: { op: "snapshot", tabId: first, includeText: false } }))).toMatch(/^browser\.tab_gone/);
    expect(value(await service.tabs({ context: later, request: { op: "list" } })).tabs.map(tab => tab.tabId)).toEqual([first]);
    expect(value(await service.state({ context })).tabs.map(tab => tab.tabId)).toEqual([first, second]);
  });
  it("does not disclose a concurrently opening tab before its task is recorded", async () => {
    const { service, driver } = setup({ taskForRun: { run: "first", other: "second" } });
    const arrived = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const tabs = driver.tabs.bind(driver);
    driver.tabs = async (request, options) => {
      const opened = await tabs(request, options);
      if (request.op === "open") { arrived.resolve(); await release.promise; }
      return opened;
    };
    const opening = service.tabs({ context: agentContext, request: { op: "open", url: composeUrl } });
    const other = browserAgent({ runId: "other" });
    await arrived.promise;
    try {
      expect(value(await service.tabs({ context: other, request: { op: "list" } })).tabs).toEqual([]);
    } finally { release.resolve(); }
    expect(value(await opening).tabs).toHaveLength(1);
    expect(value(await service.tabs({ context: other, request: { op: "list" } })).tabs).toEqual([]);
  });
  it("shows restored tabs to the owner without granting them to a chat", async () => {
    const { service, driver, openTab } = setup({ allowSharedTabs: false });
    const restored = value(await driver.tabs({ op: "open", url: composeUrl })).tabs[0]!.tabId;
    const owned = await openTab();
    expect(value(await service.tabs({ context: agentContext, request: { op: "list" } })).tabs.map(tab => tab.tabId)).toEqual([owned]);
    expect(message(await service.look({ context: agentContext, request: { op: "snapshot", tabId: restored, includeText: false } }))).toMatch(/^browser\.tab_gone/);
    expect(value(await service.state({ context })).tabs.map(tab => tab.tabId)).toEqual([owned, restored]);
  });
  it("applies read and block site rules", async () => {
    const { service, openTab, ref } = setup();
    const tabId = await openTab();
    const next = await ref({ tabId, name: "Next" });
    value(await service.setSite({ context, url: composeUrl, mode: "read" }));
    expect(message(await service.act({ context: agentContext, operationId: "r", tabId, action: click({ ref: next }) }))).toMatch(/^browser\.site_blocked/);
    expect((await service.look({ context: agentContext, request: { op: "snapshot", tabId, includeText: false } })).ok).toBe(true);
    value(await service.setSite({ context, url: "https://blocked.example/x", mode: "block" }));
    expect(message(await service.tabs({ context: agentContext, request: { op: "open", url: "https://blocked.example/" } }))).toMatch(/^browser\.site_blocked/);
    expect(message(await service.setSite({ context: agentContext, url: composeUrl, mode: "allow" }))).toMatch(/^browser\.owner_only/);
    expect(value(await service.setSite({ context, url: composeUrl, mode: "allow" })).sites).toEqual({ "https://blocked.example": "block" });
  });
  it("hands a tab to the user until the owner resumes it", async () => {
    const { service, openTab, ref } = setup();
    const tabId = await openTab();
    const next = await ref({ tabId, name: "Next" });
    expect(value(await service.handoff({ context: agentContext, request: { op: "request", tabId, reason: "sign_in" } })).state).toBe("waiting_for_user");
    expect(message(await service.look({ context: agentContext, request: { op: "snapshot", tabId, includeText: true } }))).toMatch(/^browser\.needs_user/);
    expect(message(await service.act({ context: agentContext, operationId: "x", tabId, action: click({ ref: next }) }))).toMatch(/^browser\.needs_user/);
    expect(message(await service.handoff({ context: agentContext, request: { op: "resume", tabId } }))).toMatch(/^browser\.owner_only/);
    expect(value(await service.handoff({ context, request: { op: "resume", tabId } })).state).toBe("resumed");
    expect((await service.look({ context: agentContext, request: { op: "snapshot", tabId, includeText: true } })).ok).toBe(true);
    expect((await service.act({ context: agentContext, operationId: "y", tabId, action: click({ ref: await ref({ tabId, name: "Next" }) }) })).ok).toBe(true);
  });
});
