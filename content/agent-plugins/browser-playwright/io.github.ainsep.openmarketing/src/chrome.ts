import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, stat } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserContext, Download } from "playwright-core";

export function chromeProfile({ profileRoot }: { profileRoot: string }): string {
  return join(profileRoot, "chrome");
}

/** The local Chrome channel runs visibly with its own persistent OM profile and browser sandbox. */
export async function launchChrome(required: { profileRoot: string }): Promise<BrowserContext> {
  const { chromium } = await import("playwright-core");
  const profile = chromeProfile(required);
  await mkdir(profile, { recursive: true, mode: 0o700 });
  return chromium.launchPersistentContext(profile, { channel: "chrome", headless: false, chromiumSandbox: true,
    timeout: 15_000, viewport: null });
}

/** A startup error from installed Chrome stays visible rather than opening a different profile. */
export function chromeMissing(required: { error: unknown }): boolean {
  return required.error instanceof Error
    && /^(?:browserType\.launchPersistentContext: )?Chromium distribution 'chrome' (?:is not found|is not supported on)\b/.test(required.error.message);
}

/** Keep a successful download in OM's private folder under a unique name. */
export async function saveChromeDownload(required: { profileRoot: string; download: Download }) {
  const folder = join(required.profileRoot, "downloads");
  const name = required.download.suggestedFilename().split(/[\\/]/).pop()?.slice(0, 160) || "download";
  const safeName = name.replace(/[^A-Za-z0-9._-]/g, "_");
  const path = join(folder, randomUUID() + "-" + safeName);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await required.download.saveAs(path);
  const bytes = (await stat(path)).size;
  return { name, bytes, state: "completed", openBytes: ({ maxBytes }: { maxBytes: number }) => boundedDownload({ path, bytes, maxBytes }) };
}

async function boundedDownload({ path, bytes, maxBytes }: { path: string; bytes: number; maxBytes: number }): Promise<Uint8Array | null> {
  if (bytes <= 0 || bytes > maxBytes) return null;
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stored = await file.stat();
    if (!stored.isFile() || stored.size !== bytes) return null;
    const buffer = Buffer.alloc(bytes + 1);
    const read = await file.read(buffer, 0, buffer.length, 0);
    return read.bytesRead === bytes ? buffer.subarray(0, bytes) : null;
  } finally { await file.close(); }
}
