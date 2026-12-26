import { expect, it, vi } from "vitest";
import { bootFailureHtml, openLogsUrl, quitUrl, showBootFailure, type BootFailurePorts, type BootFailureWindow } from "../src/boot-failure.js";

function fixture(load: Promise<void> = Promise.resolve()) {
 const navigate: ((event: { url: string; preventDefault(): void }) => void)[] = [];
 const closed: (() => void)[] = [];
 const window: BootFailureWindow = {
  loadUrl: vi.fn(async () => load),
  onNavigate: ({ listener }) => { navigate.push(listener); },
  onClosed: ({ listener }) => { closed.push(listener); },
  show: vi.fn(),
 };
 const ports = { createWindow: vi.fn(() => window), openLogFolder: vi.fn(), quit: vi.fn(), log: vi.fn() } satisfies BootFailurePorts;
 return { window, ports, navigate, closed };
}
const click = ({ fx, url }: { fx: ReturnType<typeof fixture>; url: string }) => { const preventDefault = vi.fn(); fx.navigate[0]({ url, preventDefault }); return preventDefault; };

it("logs the failure, opens a small window and shows it once the page loads", async () => {
 const fx = fixture();
 showBootFailure({ code: "conflict", message: "Local server port 43120 is already in use." }, fx.ports);
 expect(fx.ports.log).toHaveBeenCalledWith({ message: "boot failure [conflict]: Local server port 43120 is already in use." });
 expect(fx.ports.createWindow).toHaveBeenCalledWith({ width: 460, height: 300, title: "Open Marketing" });
 const url = vi.mocked(fx.window.loadUrl).mock.calls[0][0].url;
 expect(url.startsWith("data:text/html")).toBe(true);
 expect(decodeURIComponent(url)).toContain("Local server port 43120 is already in use.");
 expect(decodeURIComponent(url)).toContain("<code>conflict</code>");
 await new Promise(resolve => setTimeout(resolve, 0));
 expect(fx.window.show).toHaveBeenCalledOnce();
});

it("shows the window even when the page fails to load", async () => {
 const fx = fixture(Promise.reject(new Error("load failed")));
 showBootFailure({ code: "unavailable", message: "x" }, fx.ports);
 await new Promise(resolve => setTimeout(resolve, 0));
 expect(fx.window.show).toHaveBeenCalledOnce();
});

it("Open log folder and Quit links act and never navigate; other URLs only get blocked", () => {
 const fx = fixture();
 showBootFailure({ code: "unavailable", message: "x" }, fx.ports);
 expect(click({ fx, url: openLogsUrl })).toHaveBeenCalledOnce();
 expect(fx.ports.openLogFolder).toHaveBeenCalledOnce();
 expect(click({ fx, url: quitUrl })).toHaveBeenCalledOnce();
 expect(fx.ports.quit).toHaveBeenCalledOnce();
 expect(click({ fx, url: "https://evil.example" })).toHaveBeenCalledOnce();
 expect(fx.ports.openLogFolder).toHaveBeenCalledOnce();
 expect(fx.ports.quit).toHaveBeenCalledOnce();
});

it("quits when the window is closed", () => {
 const fx = fixture();
 showBootFailure({ code: "unavailable", message: "x" }, fx.ports);
 fx.closed[0]();
 expect(fx.ports.quit).toHaveBeenCalledOnce();
});

it("escapes the message, offers both buttons and states that nothing was sent", () => {
 const html = bootFailureHtml({ code: "unavailable", message: `<img src=x onerror="alert('1')">&` });
 expect(html).not.toContain("<img");
 expect(html).toContain("&#60;img");
 expect(html).toContain(`href="${openLogsUrl}">Open log folder<`);
 expect(html).toContain(`href="${quitUrl}">Quit<`);
 expect(html).toContain("Nothing was sent anywhere");
 expect(html).toContain("default-src 'none'");
});
