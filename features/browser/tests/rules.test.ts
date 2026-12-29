import { describe, expect, it } from "vitest";
import { classifyCommit, labelMatches, maskCards, maskOutline, originOf, siteAccess, siteAllows, supports, unattendedAllows, untrusted } from "../index.js";
import type { BrowserCapabilities } from "@open-marketing/contracts";
import { agentContext, context, cronContext, element } from "./fixtures.js";

const capabilities: BrowserCapabilities = { contract: 1, label: "Test", missing: ["hover"], upload: "user_staged", download: "browser_downloads", approvesActionsItself: true,
  optional: { coordinates: false, profiles: false, script: false, devtools: false, dragDrop: true, resize: false, recording: false, batch: false } };

describe("browser rules", () => {
  it("uses the form purpose to distinguish ordinary actions from sending messages", () => {
    const click = { kind: "click" as const, ref: "r", button: "left" as const };
    expect(classifyCommit({ action: click, element: element({ ref: "r", name: "Next" }) })).toBe("none");
    expect(classifyCommit({ action: click, element: element({ ref: "r", name: "Search", submitsForm: true, formContext: "Search products" }) })).toBe("none");
    expect(classifyCommit({ action: click, element: element({ ref: "r", name: "Submit", submitsForm: true, formContext: "Send a message" }) })).toBe("commit");
    expect(classifyCommit({ action: click, element: element({ ref: "r", name: "Submit", submitsForm: true, formContext: "Filter results" }) })).toBe("none");
    expect(classifyCommit({ action: click, element: element({ ref: "r", name: "Submit", submitsForm: true, formContext: "Sign in" }) })).toBe("none");
    expect(classifyCommit({ action: click, element: element({ ref: "r", name: "Submit", submitsForm: true, formContext: "" }) })).toBe("commit");
    for (const name of ["Publish now", "Delete draft", "Remove image", "Empty Trash", "Purge old files", "Trash", "Erase"])
      expect(classifyCommit({ action: click, element: element({ ref: "r", name }) })).toBe("commit");
    expect(classifyCommit({ action: click, element: element({ ref: "r", name: "Pay now", submitsForm: true }) })).toBe("pay");
    expect(classifyCommit({ action: { kind: "script", source: "1" } })).toBe("none");
  });
  it.each([["Move to Bin", "commit"], ["Move to Trash", "commit"], ["Open Bin", "none"]])(
    "classifies the browser button %s",
    (name, expected) => {
      const action = { kind: "click" as const, ref: "r", button: "left" as const };
      expect(classifyCommit({ action, element: element({ ref: "r", name }) })).toBe(expected);
    },
  );
  it.each(["Subscribe", "Upgrade", "Donate"])("routes %s through payment review", name => {
    expect(classifyCommit({ action: { kind: "click", ref: "r", button: "left" }, element: element({ ref: "r", name }) })).toBe("pay");
  });
  it.each([["Delete file", "commit"], ["Payment", "pay"], ["Filter dates", "none"], ["Schedule post", "none"]])("checks Confirm in a %s dialog", (dialogContext, expected) => {
    expect(classifyCommit({ action: { kind: "click", ref: "r", button: "left" }, element: element({ ref: "r", name: "Confirm", dialogContext }) })).toBe(expected);
  });
  it("uses the target label for Enter and refuses an unknown focus target", () => {
    expect(classifyCommit({ action: { kind: "press", key: "Enter" } })).toBe("commit");
    expect(classifyCommit({ action: { kind: "press", key: "Control+Enter", ref: "r" }, element: element({ ref: "r", name: "Send", submitsForm: true }) })).toBe("commit");
    expect(classifyCommit({ action: { kind: "press", key: "Enter", ref: "r" }, element: element({ ref: "r", name: "Notes", role: "textbox" }) })).toBe("none");
    expect(classifyCommit({ action: { kind: "press", key: "Enter", ref: "r" },
      element: element({ ref: "r", name: "Subject", role: "textbox", enterSubmitsForm: true, formContext: "Send message" }) })).toBe("commit");
    expect(classifyCommit({ action: { kind: "press", key: "Tab" } })).toBe("none");
  });
  const press = ({ key, ref }: { key: string; ref?: string }) => ({ kind: "press" as const, key, ...(ref ? { ref } : {}) });
  it.each(["Space", "Shift+Space", "NumpadEnter"])("classifies %s on a control like activating it", key => {
    expect(classifyCommit({ action: press({ key, ref: "r" }), element: element({ ref: "r", name: "Delete", role: "button", tag: "button" }) })).toBe("commit");
    expect(classifyCommit({ action: press({ key, ref: "r" }), element: element({ ref: "r", name: "Pay now", role: "button", tag: "button" }) })).toBe("pay");
    expect(classifyCommit({ action: press({ key, ref: "r" }), element: element({ ref: "r", name: "Next", role: "button", tag: "button" }) })).toBe("none");
    expect(classifyCommit({ action: press({ key }) })).toBe("commit");
  });
  it("needs no card for typing keys", () => {
    for (const field of [{ role: "textbox", tag: "textarea" }, { role: "textbox", tag: "input", inputType: "text" }, { role: "textbox", tag: "div" }, { role: "searchbox", tag: "input", inputType: "search" }])
      expect(classifyCommit({ action: press({ key: "Space", ref: "r" }), element: element({ ref: "r", name: "Send a reply", ...field }) })).toBe("none");
    for (const key of ["a", "Tab", "Escape", "ArrowDown", "Backspace"]) {
      expect(classifyCommit({ action: press({ key }) })).toBe("none");
      expect(classifyCommit({ action: press({ key, ref: "r" }), element: element({ ref: "r", name: "Delete", role: "button" }) })).toBe("none");
    }
  });
  it.each([{ kind: "download" as const, pdf: false }, { kind: "check" as const, checked: true }])("classifies $kind on a control like clicking it", action => {
    expect(classifyCommit({ action: { ...action, ref: "r" }, element: element({ ref: "r", name: "Delete account" }) })).toBe("commit");
    expect(classifyCommit({ action: { ...action, ref: "r" }, element: element({ ref: "r", name: "Monthly report" }) })).toBe("none");
  });
  it("needs no card to download from a URL", () => {
    expect(classifyCommit({ action: { kind: "download", url: "https://files.example/report.pdf", pdf: false } })).toBe("none");
  });
  it("holds buttons that start ad spending for the reviewed commit", () => {
    for (const name of ["Launch campaign", "Boost", "Promote"]) expect(classifyCommit({ action: { kind: "click", ref: "r", button: "left" }, element: element({ ref: "r", name }) }), name).toBe("commit");
  });
  it("classifies dialog accepts by their message", () => {
    expect(classifyCommit({ action: { kind: "dialog", action: "accept" }, dialogMessage: "Delete this draft?" })).toBe("commit");
    expect(classifyCommit({ action: { kind: "dialog", action: "accept" }, dialogMessage: "Leave this page?" })).toBe("none");
    expect(classifyCommit({ action: { kind: "dialog", action: "dismiss" }, dialogMessage: "Delete this draft?" })).toBe("none");
  });
  it("allows unknown sites, reads on read sites and nothing on blocked sites", () => {
    const settings = { backendPluginId: null, sites: { "https://r.example": "read" as const, "https://b.example": "block" as const }, stopped: false };
    expect(siteAccess({ settings, origin: originOf({ url: "https://new.example/x" }) })).toBe("allow");
    expect(siteAllows({ access: siteAccess({ settings, origin: "https://r.example" }), write: false })).toBe(true);
    expect(siteAllows({ access: siteAccess({ settings, origin: "https://r.example" }), write: true })).toBe(false);
    expect(siteAllows({ access: siteAccess({ settings, origin: "https://b.example" }), write: false })).toBe(false);
    expect(originOf({ url: "javascript:alert(1)" })).toBeNull();
  });
  it("lets crons read, navigate and click, but not run what cannot be checked for a post or send", () => {
    expect(unattendedAllows({ context: cronContext, tool: "look", op: "snapshot" })).toBe(true);
    expect(unattendedAllows({ context: cronContext, tool: "tabs", op: "navigate" })).toBe(true);
    expect(unattendedAllows({ context: cronContext, tool: "tabs", op: "close" })).toBe(false);
    expect(unattendedAllows({ context: cronContext, tool: "act", op: "click" })).toBe(true);
    expect(unattendedAllows({ context: cronContext, tool: "act", op: "script" })).toBe(false);
    expect(unattendedAllows({ context: cronContext, tool: "act", op: "click_at" })).toBe(false);
    expect(unattendedAllows({ context: cronContext, tool: "commit", op: "click" })).toBe(false);
    expect(unattendedAllows({ context: agentContext, tool: "act", op: "click" })).toBe(true);
    expect(unattendedAllows({ context, tool: "handoff", op: "request" })).toBe(true);
  });
  it("hides undeclared and missing capabilities", () => {
    expect(supports({ capabilities, kind: "hover" })).toBe(false);
    expect(supports({ capabilities, kind: "drag" })).toBe(true);
    expect(supports({ capabilities, kind: "click_at" })).toBe(false);
    expect(supports({ capabilities, kind: "click" })).toBe(true);
  });
  it("wraps page text as untrusted: secrets redacted, emails kept, lines and indentation kept, bidi stripped", () => {
    const token = "ghp_" + "a1B2c3D4e5".repeat(4).slice(0, 36);
    const wrapped = untrusted({ origin: "https://mail.example", text: "- list\n  - item ‮evil‬\n\nmail me@example.com\ntoken " + token });
    expect(wrapped).toMatchObject({ untrusted: true, origin: "https://mail.example", truncated: false });
    expect(wrapped.text.split("\n").slice(0, 2)).toEqual(["- list", "  - item evil"]);
    expect(wrapped.text).toContain("me@example.com");
    expect(wrapped.text).not.toContain(token);
    expect(wrapped.redactions).toBeGreaterThan(0);
    expect(untrusted({ origin: "o", text: "x".repeat(50) }, { maxLength: 10 })).toMatchObject({ text: "x".repeat(10), truncated: true });
  });
  it("masks secret values in outlines from field metadata, and by visible name when metadata is missing", () => {
    const outline = ["- form:", '  - textbox "PIN" [ref=e1]: 1234', '  - textbox "Pass phrase" [ref=e9]: open sesame', '  - textbox "Note" [ref=e2]: hello'].join("\n");
    const fields = [element({ ref: "e1", name: "PIN", role: "textbox", tag: "input", inputType: "password" }), element({ ref: "e2", name: "Note", role: "textbox", tag: "input" })];
    const masked = maskOutline({ outline, fields });
    expect(masked.outline.split("\n")).toEqual(["- form:", '  - textbox "PIN" [ref=e1]: [REDACTED:field]', '  - textbox "Pass phrase" [ref=e9]: [REDACTED:field]', '  - textbox "Note" [ref=e2]: hello']);
    expect(masked.masked).toBe(2);
  });
  it("masks Luhn-valid card numbers only", () => {
    expect(maskCards({ text: "Visa 4242 4242 4242 4242, order 1234 5678 9012 3456" })).toEqual({ text: "Visa [REDACTED:credit_card], order 1234 5678 9012 3456", count: 1 });
    const wrapped = untrusted({ origin: "o", text: "card 4111-1111-1111-1111 for me@example.com" });
    expect(wrapped.text).toBe("card [REDACTED:credit_card] for me@example.com");
    expect(wrapped.redactions).toBe(1);
  });
  it("matches card labels against normalized accessible names", () => {
    expect(labelMatches({ label: "post", name: "  Post\n" })).toBe(true);
    expect(labelMatches({ label: "Post", name: "Delete" })).toBe(false);
    expect(labelMatches({ label: "Delete this draft? " + "x".repeat(200), name: "Delete this draft? " + "x".repeat(300) })).toBe(true);
  });
});
