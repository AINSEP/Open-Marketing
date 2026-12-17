/** Platform rules for window and dock behaviour. Pure decisions; main.ts supplies the effects. */

/** macOS apps stay alive with no window; Windows and Linux quit when the last window closes. */
export function quitsWhenLastWindowCloses(required: { platform: NodeJS.Platform }): boolean {
 return required.platform !== "darwin";
}

export type ActivateAction = "focus" | "reopen" | "none";

/** Dock click: focus a live window, reopen a closed one once the app is running, otherwise nothing.
 * @example activateAction({ platform: "darwin", hasWindow: false, running: true }) // "reopen"
 */
export function activateAction(required: { platform: NodeJS.Platform; hasWindow: boolean; running: boolean }): ActivateAction {
 if (required.platform !== "darwin") return "none";
 if (required.hasWindow) return "focus";
 return required.running ? "reopen" : "none";
}
