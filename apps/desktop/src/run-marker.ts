/** Records a run that ends without a clean quit: a marker written at start and removed on quit, so one
 * that is still there at the next start is reported. Only the holder of the single-instance lock may call
 * this, which is why no process id is consulted: a second copy never gets here, and a reused id cannot
 * make a dead run look alive.
 */
export interface RunMarkerFiles {
 /** The marker's text, or undefined when there is none or it cannot be read. */
 read(required: { path: string }): string | undefined;
 write(required: { path: string; text: string }): void;
 remove(required: { path: string }): void;
}

/** Report a marker left by the previous run, then write this run's. A folder that cannot be written only
 * costs the record: nothing here throws.
 * @returns release, to call on a clean quit.
 * @example const release = markRun({ path, files, now: () => new Date(), report: log.error });
 * @complexity O(1), one small file read and write.
 */
export function markRun({ path, files, now, report }: {
 path: string;
 files: RunMarkerFiles;
 now(): Date;
 report(required: { message: string }): void;
}): () => void {
 const left = files.read({ path });
 if (left !== undefined) report({ message: `The previous run ended without a clean quit (it started ${left.slice(0, 40) || "at an unknown time"})` });
 try {
  files.write({ path, text: now().toISOString() });
 } catch {
  report({ message: "The running marker could not be written; an unclean quit of this run will not be recorded" });
 }
 return () => {
  try {
   files.remove({ path });
  } catch {
   report({ message: "The running marker could not be removed; the next start will report an unclean quit" });
  }
 };
}
