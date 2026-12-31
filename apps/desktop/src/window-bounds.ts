/** Remembered window size and position, through Jini's bounds store over a small JSON file. */
import { readWindowBounds, resolveWindowBounds, windowBoundsFilePath, writeWindowBounds, type BoundsStorePort, type WindowBounds } from "@jini-ai/desktop-host/electron/usability";

export interface BoundsFiles {
 read(required: { path: string }): string | undefined;
 write(required: { path: string; text: string }): void;
}

const boundsFileName = "window-bounds.json";

/** Store keyed by the one file path Jini derives; unreadable or foreign content reads as absent. */
export function createBoundsStore(required: { files: BoundsFiles }): BoundsStorePort {
 return {
  read: ({ key }) => {
   const text = required.files.read({ path: key });
   if (text === undefined) return undefined;
   try { return JSON.parse(text) as unknown; } catch { /* Corrupt saved geometry must not prevent opening the window. */ return undefined; }
  },
  write: ({ key, bounds }) => required.files.write({ path: key, text: JSON.stringify(bounds) }),
 };
}

export function boundsKey(required: { userDataDir: string }): string {
 return windowBoundsFilePath({ userDataDir: required.userDataDir, fileName: boundsFileName, joinPath: ({ directory, filename }) => `${directory.replace(/[\\/]+$/, "")}/${filename}` });
}

/** Saved bounds when still on a connected display, otherwise the fallback. Never throws.
 * @returns Constructor bounds: the saved rectangle, or the fallback with no remembered position.
 */
export function startupBounds(required: { store: BoundsStorePort; key: string; displays: readonly { bounds: WindowBounds }[]; fallback: WindowBounds }): WindowBounds {
 const stored = readWindowBounds({ store: required.store, key: required.key });
 const resolved = resolveWindowBounds({ stored, displays: required.displays, fallback: required.fallback });
 return stored && resolved.x !== undefined && resolved.y !== undefined ? { ...required.fallback, ...resolved } : required.fallback;
}

export interface TrackedWindow {
 getNormalBounds(): WindowBounds;
 isMinimized(): boolean;
 onGeometryChange(required: { listener: () => void }): void;
 onClose(required: { listener: () => void }): void;
}

/** Save after resize/move settle and on close. Uses normal bounds so maximize/fullscreen is not remembered as a size.
 * @complexity O(1) per event; at most one pending timer.
 */
export function rememberWindowBounds(required: { window: TrackedWindow; store: BoundsStorePort; key: string; schedule: (required: { callback: () => void; delayMs: number }) => () => void }, optional: { delayMs?: number } = {}): void {
 let cancel: (() => void) | undefined;
 const save = () => {
  cancel?.(); cancel = undefined;
  try { writeWindowBounds({ store: required.store, key: required.key, bounds: required.window.getNormalBounds() }); } catch { /* a failed save is not worth a crash */ }
 };
 const later = () => { cancel?.(); cancel = required.schedule({ callback: save, delayMs: optional.delayMs ?? 500 }); };
 required.window.onGeometryChange({ listener: later });
 required.window.onClose({ listener: save });
}
