import { createReadStream } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { buffer } from "node:stream/consumers";
import { z } from "zod";
import type { BrowserCompanionInstallation } from "@open-marketing/contracts";

const minimumBridgeVersion = 14;
const maxDiscoveryBytes = 16 * 1024;
const absolutePath = z.string().max(4096).refine(path => isAbsolute(path) && !path.includes("\0"));
const discoverySchema = z.object({
  schema: z.literal(1), node: absolutePath, entry: absolutePath, bridgeVersion: z.number().int().min(minimumBridgeVersion),
});

export type ReadCompanionDiscovery = () => Promise<unknown>;

async function readInstalledCompanion(): Promise<unknown> {
  const file = join(homedir(), ".local", "share", "ainsep", "companion.json");
  // The end offset is inclusive, so one extra byte tells us the record was oversized.
  const contents = await buffer(createReadStream(file, { start: 0, end: maxDiscoveryBytes, signal: AbortSignal.timeout(1000) }));
  return contents.length <= maxDiscoveryBytes ? JSON.parse(contents.toString("utf8")) : undefined;
}

async function readCompanionRecord({ readDiscovery = readInstalledCompanion }: { readDiscovery?: ReadCompanionDiscovery }) {
  return discoverySchema.safeParse(await readDiscovery()).data;
}

/** Read only host registration metadata. Never disclose paths, launch a process, or connect to a tab. */
export async function probeCompanionInstallation(required: { readDiscovery?: ReadCompanionDiscovery }): Promise<BrowserCompanionInstallation> {
  try { return await readCompanionRecord(required) ? "installed" : "missing"; }
  catch (error) {
    return error instanceof Error && "code" in error && error.code === "ENOENT" ? "missing" : "unavailable";
  }
}

/** Prefer the owner's saved entry, otherwise read the installed companion's registration on demand. */
export async function findCompanion(required: { override?: string; readDiscovery?: ReadCompanionDiscovery }): Promise<{ entry: string; node?: string } | undefined> {
  if (required.override) return { entry: required.override };
  return readCompanionRecord(required).catch(() => { /* A missing or unreadable record means discovery has no connection to offer. */ return undefined; });
}
