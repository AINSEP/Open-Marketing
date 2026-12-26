import { browserRefusal } from "@open-marketing/contracts";
import type { BrowserCredentialElement, BrowserDriver, CallOptions, Outcome } from "@open-marketing/contracts";
import type { TabState } from "./connection.js";
import { originOf } from "./snapshot.js";

const maxValueLength = 8192;
type Capture = Omit<Parameters<NonNullable<BrowserDriver["captureCredential"]>>[0], "tabId"> & { tab: TabState };

function readElement({ tab, element }: { tab: TabState; element: BrowserCredentialElement }): Promise<string | null> {
  const locator = element.selector === undefined
    ? tab.page.getByLabel(element.label, { exact: true })
    : tab.page.locator("css=" + element.selector);
  // Strict locator evaluation rejects duplicate matches. Read visible main-document elements only.
  return locator.evaluate((node, limit) => {
    if (!(node instanceof HTMLElement) || window !== window.top || !node.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return null;
    const value = node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement ? node.value : node.innerText.trim();
    return value.length <= limit && value.trim() ? value : null;
  }, maxValueLength, { timeout: 2000 });
}

/** Keep page values behind the host callback and bind the read to one live document. */
export async function captureCredential({ tab, origin, elements, seal }: Capture, options?: CallOptions): Promise<Outcome<void>> {
  if (tab.controller === "user") return browserRefusal({ reason: "needs_user" });
  if (originOf({ url: tab.page.url() }) !== origin) return browserRefusal({ reason: "site_blocked" });
  tab.protected = true;
  const generation = tab.generation;
  const values = await Promise.all(elements.map(element => readElement({ tab, element }))).catch(() => { /* An incomplete snapshot is unusable. The capture returns no partial values. */ return null; });
  if (options?.signal?.aborted) return browserRefusal({ reason: "stopped" });
  if (generation !== tab.generation || tab.controller !== "agent" || tab.page.isClosed() || tab.released) return browserRefusal({ reason: "stale_ref" });
  if (!values || !values.every(value => value !== null))
    return browserRefusal({ reason: "stale_ref", detail: "a credential element is missing, ambiguous, hidden or invalid" });
  return seal({ values }, options);
}
