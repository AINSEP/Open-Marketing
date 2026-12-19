// Test-only Electron main: the desktop's real browser host (built apps/desktop/dist/browser-host.js) over newline-delimited
// JSON on stdin/stdout instead of the server child's IPC channel. Started by driver.test.ts; never shipped.
import { app, BrowserWindow, session } from "electron";
import { mkdir } from "node:fs/promises";
import { createInterface } from "node:readline";

import { createBrowserHost } from "../../dist/browser-host.js";
app.setPath("userData", process.env.OM_E2E_USER_DATA);
app.on("window-all-closed", () => {});

// Electron emits ready after loading its ESM entry point.
void app.whenReady().then(startHost);

function startHost() {
  const listeners = new Set();
  createInterface({ input: process.stdin }).on("line", line => { if (line.startsWith("OMB ")) for (const listener of listeners) listener({ message: JSON.parse(line.slice(4)) }); });
  process.stdin.on("end", () => app.exit(0));
  createBrowserHost({
    createSession: ({ partition }) => session.fromPartition(partition),
    // Playwright's pointer actionability checks need animation frames even when Xvfb backgrounds an inactive window.
    createWindow: ({ ...options }) => new BrowserWindow({
      ...options, webPreferences: { ...options.webPreferences, backgroundThrottling: false },
    }),
    fromWebContents: ({ contents }) => BrowserWindow.fromWebContents(contents),
    makeDirectory: async ({ path }) => { await mkdir(path, { recursive: true }); },
    chromeVersion: process.versions.chrome,
    downloadsDir: process.env.OM_E2E_DOWNLOADS,
    channel: {
      send: ({ message }) => { process.stdout.write("OMB " + JSON.stringify(message) + "\n"); },
      onMessage: ({ listener }) => { listeners.add(listener); return () => listeners.delete(listener); },
    },
  });
  process.stdout.write("OMB-READY\n");
}
