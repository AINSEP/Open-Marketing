import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";

async function isFile(required: { path: string }): Promise<boolean> {
  return lstat(required.path).then(entry => entry.isFile(), () => false);
}

/** Locate a bundled companion on first use. A saved override takes precedence over the vendor directory. */
export async function findCompanion(required: { stateRoot?: string; override?: string }): Promise<string | undefined> {
  if (required.override || !required.stateRoot) return required.override;
  const vendor = join(required.stateRoot, "vendor");
  const entries = await readdir(vendor, { withFileTypes: true }).catch(() => []);
  const candidates = entries.filter(entry => entry.isDirectory() && entry.name.startsWith("ainsep-in-browsers-"))
    .map(entry => entry.name).sort((left, right) => right.localeCompare(left, undefined, { numeric: true })).slice(0, 100);
  for (const candidate of candidates) {
    const path = join(vendor, candidate, "apps", "chrome-native-host", "ainsep.mjs");
    if (await isFile({ path })) return path;
  }
}
