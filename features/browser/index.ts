/** Browser driver safety core: one wrapper around any backend (Stop-all, site rules, masking, untrusted text, commit split, audit).
 * Construction is inert; all I/O is injected through ports. */
export { createBrowserService } from "./src/service.js";
export type { BrowserService, BrowserServiceDeps, BrowserLookView, BrowserElementView, BrowserState } from "./src/service.js";
export type { BrowserAuditPort, BrowserBackendsPort, BrowserDigest, BrowserFilesPort, BrowserSettingsPort } from "./src/ports.js";
export { comparePostingAccount, postingApprovalNeeded, postingReviewSchema, postingReviewText } from "./src/posting-account.js";
export type { PostingAccountsPort, PostingReview } from "./src/posting-account.js";
export { browserSettingsSchema, browserSiteModeSchema, defaultBrowserSettings } from "./src/schemas.js";
export type { BrowserSettings, BrowserSiteMode } from "./src/schemas.js";
export { classifyCommit, commitLabelClass, labelMatches, maskCards, maskOutline, originOf, siteAccess, siteAllows, supports, unattendedAllows, untrusted } from "./src/rules.js";
export type { CommitClass, SiteAccess, UntrustedText } from "./src/rules.js";
export { createMemoryBrowserDriver, createMemoryBrowserSettings } from "./src/memory.js";
export type { FakePage, MemoryBrowserDriver, MemoryBrowserFault } from "./src/memory.js";
export { createBrowserDownloadHandoff, type BrowserDownloadHandoff } from "./src/download-handoff.js";
