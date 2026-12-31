import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { browserLogCause, browserRecentSiteLimit, browserRecentSitesSchema, type BrowserRecentSite, type ClockPort } from "@open-marketing/contracts";
import type { Page } from "playwright-core";

export type ProfileSitesDeps = {
  profileRoot: string;
  clock: ClockPort;
  writeProfileJson(input: { filePath: string; data: unknown }): Promise<void>;
};

/** The part of a connection tab a visit needs. Importing the connection's own type would form a cycle. */
type VisitedTab = { page: Page; protected?: true };

const maxBytes = 32768;

function missing({ error }: { error: unknown }): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function readSites({ filePath }: { filePath: string }): Promise<BrowserRecentSite[]> {
  const file = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) return [];
    const buffer = Buffer.alloc(maxBytes + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (!bytesRead || bytesRead > maxBytes) return [];
    // Stored metadata is untrusted input. A damaged file is replaced on the next visit.
    try {
      const parsed = browserRecentSitesSchema.safeParse(JSON.parse(buffer.toString("utf8", 0, bytesRead)));
      return parsed.success ? parsed.data : [];
    } catch { /* An unreadable history must not prevent opening a browser profile. */ return []; }
  } finally { await file.close(); }
}

function siteOrigin({ url }: { url: string }): string | undefined {
  if (!URL.canParse(url)) return;
  const page = new URL(url);
  if (page.protocol === "http:" || page.protocol === "https:") return page.origin;
}

function report({ step, error }: { step: "read" | "save"; error: unknown }): void {
  if (missing({ error })) return; // The profile is new or has already been cleared.
  const code = error instanceof Error && "code" in error && typeof error.code === "string" && /^E[A-Z]+$/.test(error.code) ? error.code : "unknown";
  process.stderr.write("browser.profile-sites " + step + " failed: " + code + "\n");
}

/** Keep a small origin index within the dedicated profile, so deleting the profile also removes its visits. */
export function createProfileSites({ filePath, clock, writeProfileJson }: Omit<ProfileSitesDeps, "profileRoot"> & { filePath: string }) {
  let saving = Promise.resolve();
  let pending = 0;

  function read() {
    return readSites({ filePath }).catch(error => { report({ step: "read", error }); return []; });
  }

  function visit({ url, readTitle }: { url: string; readTitle(): Promise<string | undefined> }): void {
    const origin = siteOrigin({ url });
    if (!origin || pending >= browserRecentSiteLimit) return;
    const visitedAt = clock.now({});
    pending++;
    saving = saving.then(async () => {
      const raw = await readTitle();
      if (raw === undefined) return;
      const title = browserLogCause({ text: raw.slice(0, 1024) }).replace(/\s+/g, " ").trim().slice(0, 200);
      const previous = (await read()).filter(site => site.origin !== origin);
      const next = browserRecentSitesSchema.safeParse([{ origin, title, visitedAt }, ...previous].slice(0, browserRecentSiteLimit));
      if (next.success) await writeProfileJson({ filePath, data: next.data });
    }).catch(error => report({ step: "save", error })).finally(() => { pending--; });
  }

  return { visit, flushed: () => saving, async list() { await saving; return read(); } };
}

export function watchProfileVisit({ tab, sites }: { tab: VisitedTab; sites: ReturnType<typeof createProfileSites> }): void {
  tab.page.on("domcontentloaded", () => {
    if (tab.protected) return;
    const url = tab.page.url();
    sites.visit({ url, async readTitle() {
      const title = await tab.page.title();
      // The title belongs to the same page and must never come from protected handoff content.
      if (!tab.protected && tab.page.url() === url) return title;
    } });
  });
}
