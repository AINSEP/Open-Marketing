import type { AppError } from "@open-marketing/contracts";

/** Small window shown when the app cannot start: plain-language message, Open log folder, Quit.
 * No preload and no network: the buttons are links to two private schemes that will-navigate intercepts.
 */
export const openLogsUrl = "om-boot://open-logs";
export const quitUrl = "om-boot://quit";

export interface BootFailureWindow {
 loadUrl(required: { url: string }): Promise<void>;
 /** Every attempted navigation; the listener decides, and must cancel it. */
 onNavigate(required: { listener: (event: { url: string; preventDefault(): void }) => void }): void;
 onClosed(required: { listener: () => void }): void;
 show(): void;
}

export interface BootFailurePorts {
 createWindow(required: { width: number; height: number; title: string }): BootFailureWindow;
 openLogFolder(): void;
 quit(): void;
 log(required: { message: string }): void;
}

const escapeHtml = ({ text }: { text: string }) => text.replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`);

/** The page: escaped message, two links, a CSP that allows only its own inline style. */
export function bootFailureHtml(required: Pick<AppError, "code" | "message">): string {
 return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Open Marketing could not start</title>
<style>body{font:15px system-ui,sans-serif;margin:28px;color:#1c1c1e}h1{font-size:18px;margin:0 0 12px}p{line-height:1.45;margin:0 0 12px}.row{margin-top:20px;display:flex;gap:10px}a{padding:7px 16px;border-radius:6px;border:1px solid #8e8e93;color:inherit;text-decoration:none}a.primary{background:#0a60ff;border-color:#0a60ff;color:#fff}@media(prefers-color-scheme:dark){body{background:#1c1c1e;color:#f2f2f7}}</style>
<h1>Open Marketing could not start</h1>
<p>${escapeHtml({ text: required.message })} <code>${escapeHtml({ text: required.code })}</code></p>
<p>Nothing was sent anywhere. The details are saved in a log file on this computer.</p>
<div class="row"><a class="primary" href="${openLogsUrl}">Open log folder</a><a href="${quitUrl}">Quit</a></div>`;
}

/** Show the window and route its two links; the failure itself is always logged first.
 * @example showBootFailure({ code: "conflict", message: "Port in use" }, ports);
 * @complexity O(1).
 */
export function showBootFailure(required: Pick<AppError, "code" | "message">, ports: BootFailurePorts): BootFailureWindow {
 ports.log({ message: `boot failure [${required.code}]: ${required.message}` });
 const window = ports.createWindow({ width: 460, height: 300, title: "Open Marketing" });
 window.onNavigate({ listener: event => {
  event.preventDefault();
  if (event.url === openLogsUrl) ports.openLogFolder();
  else if (event.url === quitUrl) ports.quit();
 } });
 window.onClosed({ listener: () => ports.quit() });
 void window.loadUrl({ url: `data:text/html;charset=utf-8,${encodeURIComponent(bootFailureHtml(required))}` }).then(() => window.show(), () => /* Even a failed fallback page must leave the owner a window they can close. */ window.show());
 return window;
}
