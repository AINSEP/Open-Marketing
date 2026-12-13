/** Shared BrowserDriver contract over the real in-app stack: the desktop's browser host in Electron, the CDP shim and playwright-core.
 * Needs Electron, so it runs only with OM_INAPP_BROWSER_E2E=<Electron binary> after `pnpm --filter @open-marketing/desktop build`. */
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, it } from "vitest";
import { browserDriverSuite, driverSuiteHtml, DRIVER_SUITE_FRAME_HTML } from "@open-marketing/browser/testing";
import { createBrowserBackend } from "../src/index.js";
import type { CdpRelayEvent, CdpRelayPort, CdpRelayReply, OpenCdpRelay } from "../src/index.js";

const electron = process.env.OM_INAPP_BROWSER_E2E;
// The desktop owns the harness: it imports the built browser host (apps/desktop/dist/browser-host.js).
const hostHarness = fileURLToPath(new URL("../../../../../apps/desktop/tests/fixtures/browser-host-e2e.mjs", import.meta.url));

function serve(required: { host: string; pages: Record<string, string> }): Promise<{ server: Server; origin: string }> {
  const server = createServer((request, response) => {
    response.setHeader("content-type", "text/html");
    response.end(required.pages[request.url ?? "/"] ?? "<!doctype html><title>Popup</title><p>Popup page</p>");
  });
  return new Promise(resolve => server.listen(0, required.host, () => {
    const address = server.address();
    resolve({ server, origin: "http://" + required.host + ":" + (typeof address === "object" && address ? address.port : 0) });
  }));
}

/** Failure-only CDP trace: directions, kinds, ids and methods only, never params, results or values. */
type TraceEntry = { ms: number; dir: "out" | "in"; t: string; id?: number; method?: string; error: boolean };
const traceLimit = 200;
let traceStart = Date.now();
const trace: TraceEntry[] = [];

function traced(required: { entry: Omit<TraceEntry, "ms"> }): void {
  trace.push({ ms: Date.now() - traceStart, ...required.entry });
  if (trace.length > traceLimit) trace.shift();
}

beforeEach(({ onTestFailed }) => {
  traceStart = Date.now();
  trace.length = 0;
  onTestFailed(() => {
    for (const entry of trace) console.error(`[${entry.ms}ms] ${entry.dir} t=${entry.t}` + (entry.id === undefined ? "" : ` id=${entry.id}`) + (entry.method === undefined ? "" : ` ${entry.method}`) + (entry.error ? " error" : ""));
  });
});

/** Test-side copy of the server's relay over the fixture's stdout lines. */
function stdioRelay(required: { child: ReturnType<typeof spawn> }): OpenCdpRelay {
  let nextId = 1;
  const pending = new Map<number, (reply: CdpRelayReply) => void>();
  const listeners = new Set<(event: CdpRelayEvent) => void>();
  const buffered: CdpRelayEvent[] = [];
  createInterface({ input: required.child.stdout! }).on("line", line => {
    if (!line.startsWith("OMB ")) return;
    const message = JSON.parse(line.slice(4)) as { t: string; id?: number; method?: string; error?: string; result?: unknown };
    traced({ entry: { dir: "in", t: message.t, id: message.id, method: message.method, error: message.error !== undefined } });
    if (message.t !== "res") { if (listeners.size === 0) buffered.push(message as CdpRelayEvent); for (const listener of listeners) listener(message as CdpRelayEvent); return; }
    const callback = pending.get(message.id!);
    pending.delete(message.id!);
    callback?.(message.error ? { error: new Error(message.error) } : { result: message.result });
  });
  const call: CdpRelayPort["call"] = input => {
    const id = nextId++;
    pending.set(id, input.callback);
    traced({ entry: { dir: "out", t: input.command.t, id, method: "method" in input.command ? input.command.method : undefined, error: false } });
    required.child.stdin!.write("OMB " + JSON.stringify({ om: "browser", ...input.command, id }) + "\n");
  };
  return async () => {
    const hello = await new Promise<CdpRelayPort["hello"]>((resolve, reject) => {
      const id = nextId++;
      pending.set(id, reply => reply.error ? reject(reply.error) : resolve(reply.result as CdpRelayPort["hello"]));
      traced({ entry: { dir: "out", t: "connect", id, error: false } });
      required.child.stdin!.write("OMB " + JSON.stringify({ om: "browser", t: "connect", id }) + "\n");
    });
    return { ok: true, value: { hello, artifactsDir: mkdtempSync(join(tmpdir(), "om-inapp-artifacts-")), call,
      on: input => { listeners.add(input.listener); for (const event of buffered.splice(0)) input.listener(event); return () => { listeners.delete(input.listener); }; },
      close: () => undefined } };
  };
}

async function start() {
  const frame = await serve({ host: "127.0.0.1", pages: { "/frame": DRIVER_SUITE_FRAME_HTML } });
  const frameUrl = frame.origin + "/frame";
  const page = await serve({ host: "localhost", pages: { "/": driverSuiteHtml({ frameUrl }) } });
  const scratch = mkdtempSync(join(tmpdir(), "om-inapp-e2e-"));
  const child = spawn(electron!, [hostHarness], { stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, OM_E2E_USER_DATA: join(scratch, "user-data"), OM_E2E_DOWNLOADS: join(scratch, "downloads") } });
  await new Promise<void>(resolve => { createInterface({ input: child.stdout! }).on("line", line => { if (line === "OMB-READY") resolve(); }); });
  const driver = createBrowserBackend({ openCdpRelay: stdioRelay({ child }) });
  const close = async () => { child.stdin!.end(); child.kill(); frame.server.close(); page.server.close(); };
  return { driver, url: page.origin + "/", frameUrl, close };
}

if (electron) browserDriverSuite({ name: "in-app browser driver (Electron + playwright-core)", create: start });
else describe.skip("in-app browser driver: set OM_INAPP_BROWSER_E2E to an Electron binary", () => { it("needs Electron", () => undefined); });
