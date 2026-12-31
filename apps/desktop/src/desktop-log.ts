/** Local-only rotating log file. Nothing here leaves the machine: no telemetry, no upload.
 * The file system is injected; main.ts binds node:fs and Electron's logs path.
 */
export interface LogFiles {
 makeDirectory(required: { path: string }): void;
 append(required: { path: string; text: string }): void;
 size(required: { path: string }): number;
 rename(required: { from: string; to: string }): void;
 remove(required: { path: string }): void;
}

export interface DesktopLog {
 /** Path of the active log file. */
 readonly path: string;
 info(required: { message: string }): void;
 error(required: { message: string }): void;
}

const defaultMaxBytes = 1_000_000;
const defaultKeep = 3;

/** Shift app.log -> app.1.log -> ... dropping the oldest. Rotation failures never reach the app. */
function rotate(required: { files: LogFiles; path: string; keep: number }): void {
 const { files, path, keep } = required;
 const stem = path.replace(/\.log$/, "");
 files.remove({ path: `${stem}.${keep}.log` });
 for (let index = keep - 1; index >= 1; index--) {
  try { files.rename({ from: `${stem}.${index}.log`, to: `${stem}.${index + 1}.log` }); } catch { /* Earlier rotations may not have created this log yet. */ }
 }
 files.rename({ from: path, to: `${stem}.1.log` });
}

/** Create the log; the directory is made once and every write is best effort.
 * @example createDesktopLog({ files, directory: app.getPath("logs"), now: () => new Date() }).info({ message: "ready" });
 * @complexity O(keep) per rotation, O(1) otherwise.
 */
export function createDesktopLog(required: { files: LogFiles; directory: string; now: () => Date }, optional: { maxBytes?: number; keep?: number; name?: string } = {}): DesktopLog {
 const { files, directory, now } = required;
 const maxBytes = optional.maxBytes ?? defaultMaxBytes;
 const keep = optional.keep ?? defaultKeep;
 const path = `${directory.replace(/[\\/]+$/, "")}/${optional.name ?? "app"}.log`;
 let ready = false;

 function write(input: { level: string; message: string }): void {
  try {
   if (!ready) { files.makeDirectory({ path: directory }); ready = true; }
   const text = `${now().toISOString()} ${input.level} ${input.message.replace(/\r?\n/g, "\n  ")}\n`;
   const size = files.size({ path });
   if (size > 0 && size + Buffer.byteLength(text, "utf8") > maxBytes) rotate({ files, path, keep });
   files.append({ path, text });
  } catch { /* logging must never take the app down */ }
 }

 return { path, info: input => write({ level: "INFO", message: input.message }), error: input => write({ level: "ERROR", message: input.message }) };
}
