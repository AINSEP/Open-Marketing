import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { browserActReceiptSchema, browserCapabilitiesSchema, browserSnapshotSchema, browserTabSchema } from "@open-marketing/contracts";
import type { BrowserDriver, BrowserElement, Outcome } from "@open-marketing/contracts";
import type { FakePage } from "../index.js";

/** The fixture every backend serves at `url`, with `frameUrl` on a different SITE (e.g. localhost vs 127.0.0.1;
 * a second port on the same host keeps the iframe in process). Real backends serve driverSuiteHtml and
 * DRIVER_SUITE_FRAME_HTML; the memory driver uses driverSuitePage. */
export function driverSuiteHtml(required: { frameUrl: string }): string {
  return `<!doctype html><html><head><title>Fixture</title></head><body>
<p>Fixture page ready</p>
<label>Message <input name="message"></label>
<label>Password <input type="password" name="pw" value="hunter2-secret"></label>
<button type="button" onclick="confirm('Continue?')">Ask</button>
<a href="/popup" target="_blank">Popup</a>
<iframe title="Embedded" src="${required.frameUrl}"></iframe>
</body></html>`;
}
export const DRIVER_SUITE_FRAME_HTML = `<!doctype html><html><body><button type="button">Inside frame</button></body></html>`;

export function driverSuitePage(required: { url: string; frameUrl: string }): FakePage {
  const origin = new URL(required.url).origin;
  const base = { tag: "button", submitsForm: false, frameOrigin: origin, disabled: false };
  return { url: required.url, title: "Fixture", text: "Fixture page ready", values: { pw: "hunter2-secret" }, elements: [
    { ...base, ref: "message", name: "Message", role: "textbox", tag: "input", fieldName: "message" },
    { ...base, ref: "pw", name: "Password", role: "textbox", tag: "input", inputType: "password", fieldName: "pw" },
    { ...base, ref: "ask", name: "Ask", role: "button" },
    { ...base, ref: "popup", name: "Popup", role: "link", tag: "a" },
    { ...base, ref: "inside", name: "Inside frame", role: "button", frameOrigin: new URL(required.frameUrl).origin },
  ], onClick: { ask: { dialog: "Continue?" }, popup: { popup: origin + "/popup" } } };
}

function value<T>(outcome: Outcome<T>): T {
  if (!outcome.ok) throw new Error(outcome.error.message);
  return outcome.value;
}
function failure(outcome: Outcome<unknown>): string { return outcome.ok ? "ok" : outcome.error.message; }

/** One mechanical contract for every BrowserDriver (memory, in-app, AINSEP). Policy is the core's; this checks mechanics only. */
export function browserDriverSuite(required: { name: string; expectedMissing: readonly string[]; snapshotFieldNames?: false; create: () => Promise<{ driver: BrowserDriver; url: string; frameUrl: string; close?: () => Promise<void> }> }): void {
  // Every case here drives a real backend on a shared runner, so none of them fits the unit-test default.
  describe(required.name, { timeout: 20_000 }, () => {
    let driver: BrowserDriver;
    let url: string;
    let frameUrl: string;
    let close: (() => Promise<void>) | undefined;
    beforeEach(async () => { ({ driver, url, frameUrl, close } = await required.create()); });
    afterEach(async () => { await driver.dispose({}); await close?.(); });

    async function openFixture(): Promise<string> {
      const tabs = value(await driver.tabs({ op: "open", url })).tabs;
      return tabs.find(tab => tab.url.startsWith(url))!.tabId;
    }
    async function field(input: { tabId: string; name: string }): Promise<BrowserElement> {
      const found = value(await driver.look({ op: "find", tabId: input.tabId, query: input.name }));
      if (found.op !== "find" || !found.matches[0]) throw new Error("missing " + input.name);
      return found.matches[0];
    }
    function has(input: { item: string }): boolean { return !driver.capabilities({}).missing.includes(input.item as never); }

    it("declares contract 1 capabilities", () => {
      const capabilities = browserCapabilitiesSchema.parse(driver.capabilities({}));
      expect(capabilities.contract).toBe(1);
      expect(capabilities.missing).toEqual(required.expectedMissing);
    });
    it("opens and lists tabs in the contract shape", async () => {
      const tabId = await openFixture();
      const tabs = value(await driver.tabs({ op: "list" })).tabs;
      expect(tabs.map(tab => browserTabSchema.parse(tab).tabId)).toContain(tabId);
    });
    it("snapshots fields with refs in the contract shape", async () => {
      const tabId = await openFixture();
      const look = value(await driver.look({ op: "snapshot", tabId, includeText: true }));
      if (look.op !== "snapshot") throw new Error("expected snapshot");
      expect(browserSnapshotSchema.parse(look.snapshot).fields.some(e => e.name === "Message")).toBe(true);
      expect(look.snapshot.text).toContain("Fixture page ready");
    });
    it("lists every form field with raw attributes and one outline line per field ref", async () => {
      const tabId = await openFixture();
      const look = value(await driver.look({ op: "snapshot", tabId, includeText: false }));
      if (look.op !== "snapshot") throw new Error("expected snapshot");
      const password = look.snapshot.fields.find(e => e.inputType === "password");
      expect(password?.inputType).toBe("password");
      // AINSEP 0.6.0 exposes the label but no DOM name, even for non-sensitive fields.
      const message = look.snapshot.fields.find(e => e.name === "Message");
      expect(message).toBeDefined();
      expect(message?.fieldName).toBe(required.snapshotFieldNames === false ? undefined : "message");
      expect(message?.inputType).not.toBe("password");
      for (const field of [password, message]) expect(look.snapshot.outline.split("\n").filter(line => line.includes("[ref=" + field?.ref + "]"))).toHaveLength(1);
    });
    it("reaches into a cross-site iframe", async () => {
      if (!has({ item: "frames" })) return;
      const tabId = await openFixture();
      const inside = await field({ tabId, name: "Inside frame" });
      expect(inside.frameOrigin).toBe(new URL(frameUrl).origin);
      expect(new URL(frameUrl).origin).not.toBe(new URL(url).origin);
    });
    it("makes refs stale after any action and never reports confirmed by itself", async () => {
      const tabId = await openFixture();
      const message = await field({ tabId, name: "Message" });
      const receipt = browserActReceiptSchema.parse(value(await driver.act({ tabId, action: { kind: "type", ref: message.ref, text: "hello" } })));
      expect(receipt.status).not.toBe("confirmed");
      expect(failure(await driver.look({ op: "element", tabId, ref: message.ref }))).toMatch(/^browser\.stale_ref/);
      const fresh = await field({ tabId, name: "Message" });
      expect(value(await driver.look({ op: "verify", tabId, condition: { kind: "value", ref: fresh.ref, value: "hello" } }))).toEqual({ op: "verify", passed: true });
    });
    it("keeps refs usable after listing tabs and reading an element live", async () => {
      const tabId = await openFixture();
      const message = await field({ tabId, name: "Message" });
      const ask = await field({ tabId, name: "Ask" });
      value(await driver.tabs({ op: "list" }));
      for (const { ref, name } of [message, ask]) {
        expect(value(await driver.look({ op: "element", tabId, ref, live: true }))).toMatchObject({ op: "element", element: { ref, name } });
      }
      expect((await driver.act({ tabId, action: { kind: "type", ref: message.ref, text: "hello" } })).ok).toBe(true);
    });
    it("evaluates wait and verify conditions", async () => {
      const tabId = await openFixture();
      expect(value(await driver.look({ op: "wait", tabId, until: { kind: "text_present", text: "Fixture page ready" }, timeoutMs: 2000 }))).toEqual({ op: "wait", passed: true });
      expect(value(await driver.look({ op: "verify", tabId, condition: { kind: "text_absent", text: "Fixture page ready" } }))).toEqual({ op: "verify", passed: false });
    });
    it("blocks other actions while a dialog is open", async () => {
      if (!has({ item: "dialogs" })) return;
      const tabId = await openFixture();
      const ask = await field({ tabId, name: "Ask" });
      const receipt = value(await driver.act({ tabId, action: { kind: "click", ref: ask.ref, button: "left" } }));
      expect(receipt.observed.dialog?.message).toBe("Continue?");
      expect(failure(await driver.act({ tabId, action: { kind: "press", key: "Tab" } }))).toMatch(/^browser\.dialog_open/);
      expect(value(await driver.act({ tabId, action: { kind: "dialog", action: "dismiss" } })).status).not.toBe("unknown");
    });
    it("reports popups as new tabs with their opener", async () => {
      if (!has({ item: "popups" })) return;
      const tabId = await openFixture();
      const popup = await field({ tabId, name: "Popup" });
      const receipt = value(await driver.act({ tabId, action: { kind: "click", ref: popup.ref, button: "left" } }));
      const tabs = value(await driver.tabs({ op: "list" })).tabs;
      expect(tabs.find(tab => tab.tabId === receipt.observed.newTabId)?.openerTabId).toBe(tabId);
    });
    it("takes a masked screenshot", async () => {
      if (!has({ item: "screenshot" })) return;
      const tabId = await openFixture();
      const message = await field({ tabId, name: "Message" });
      const shot = value(await driver.look({ op: "screenshot", tabId, fullPage: false, mask: [message.ref] }));
      expect(shot.op === "screenshot" && shot.image.bytes.length > 0).toBe(true);
    });
    it("stop drops refs but keeps tabs", async () => {
      const tabId = await openFixture();
      const message = await field({ tabId, name: "Message" });
      value(await driver.stop({}));
      expect(failure(await driver.look({ op: "element", tabId, ref: message.ref }))).toMatch(/^browser\.stale_ref/);
      expect(value(await driver.tabs({ op: "list" })).tabs.some(tab => tab.tabId === tabId)).toBe(true);
    });
    it("refuses unknown tabs with tab_gone", async () => {
      expect(failure(await driver.look({ op: "snapshot", tabId: "missing-tab", includeText: false }))).toMatch(/^browser\.tab_gone/);
    });
    it("hands a tab to the user", async () => {
      if (!has({ item: "handoff" })) return;
      const tabId = await openFixture();
      expect(value(await driver.handoff({ op: "request", tabId, reason: "sign_in" })).state).toBe("waiting_for_user");
    });
  });
}
