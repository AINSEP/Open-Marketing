# Jini extraction specs (12-18)

OM `ainsep/main` at `c011c1a44d53e8e3ce39d6491973d426633b69be` (this branch’s parent). Ranges are inclusive. OM signatures show inferred results where useful and optional settings as a second object.

Proposed Jini signatures take one object and use structural equivalents of the OM types below. Package homes and parity are proposals. Tests were inspected only.

## 1. Center a window in a work area

**Source** — `apps/desktop/src/electron-host.ts:51–80,143–170` and `apps/desktop/src/main.ts:239–245`. `window-bounds.ts:27–34` handles saved geometry.

**Keep** — Merge both OM helpers into the proposed `centerInWorkArea(required: { workArea: Rectangle; size: Pick<Rectangle, "width" | "height"> }): Rectangle`. OM has `centeredWindowBounds(required: { workArea: Rectangle; bounds: Pick<Rectangle, "width" | "height"> }): Rectangle` and `initialWindowBounds(required: { workArea: Rectangle }): Rectangle`. Rectangle is structurally `{ x: number; y: number; width: number; height: number }`.

**Stays in OM** — Supply 1360×900 and the primary work area as the `startupBounds` fallback. Keep saved geometry and `ensureWindowVisible` with the host. Recovery uses live dimensions and the cursor display.

**Edge cases** — Clamp both axes independently, preserve the work-area origin including negative coordinates, and floor each half-gap. Keep windows with at least 1 DIP of overlap. Re-read the layout after show because constructor placement can be stale. Native recovery errors pass through the existing open failure boundary. See `electron-host.ts:51–80,162–168`.

**Tests** — `apps/desktop/tests/electron-host.test.ts:259–271,286–339` has “centers and caps initial geometry inside the primary work area %j”, “checks one-DIP overlap against every work area: %j”, “recovers an off-screen restored window on the cursor display %j after showing”, “preserves a visible window on the negative-x external display”, “uses the display layout at show time after a display changes during load”, “centers restored dimensions without growing them”, and “maps a native recovery failure to the existing safe open error and destroys the window”. Lines 300–311 already cover odd vertical gaps and shrinking. Gap — zero-size cursor destination.

**Delete after swap** — Remove both geometry exports from `electron-host.ts:51–68`. Drop `Rectangle` at line 2, extend the Jini import at 5 and pass `size: bounds` at 79. Retain `ElectronEffects` and supply the OM default via Jini in `main.ts:16,240`. Retarget `electron-host.test.ts:4,265,331` and retain recovery assertions in OM.

**Suggested Jini home** — `@jini-ai/desktop-host/electron/usability`.

## 2. CLI workspace and image staging

**Source** — `apps/agent/src/runtime/cli-attachments.ts:1–34`, `apps/agent/src/runtime/cli.ts:17–36,264–312`, `apps/server/src/runs.ts:247–306`, `packages/contracts/src/api/index.ts:66–83,255–259`.

**Keep** — `type AttachmentFiles = Pick<typeof import('node:fs/promises'), 'mkdir' | 'mkdtemp' | 'writeFile' | 'rm'>`. Current `prepareCliWorkspace(required: { fs: AttachmentFiles; root: string; run: StartRunRequest }): Promise<string>` and `stageCliImages(required: { fs: AttachmentFiles; root: string; run: StartRunRequest; images: NonNullable<AssistantContext['images']> }): Promise<{ paths: string[]; root: string; close: () => Promise<void> }>`.

Proposed `prepareCliTurn(input: { fs: AttachmentFiles; root: string; workspaceKey: string; runKey: string; workspacePrefix: string; batchPrefix: string; images: readonly { mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; data: string }[]; stageEmpty?: boolean; limits: { count: number; perImageBytes: number; totalBytes: number } }): Promise<{ cwd: string; root?: string; paths: string[]; close(): Promise<void> }>`.

**Stays in OM** — Private root, grants, scoped media reads, sniffing, base64 transport, document names/writes, Stop and retry. Pass JSON of `[run.context.scope, run.conversationId]` and `[run.context.scope, run.runId]` with `.om-session-` and `.om-chat-` prefixes. Preserve SHA-256 hex suffixes for resume. OM checks 160 MiB combined and, in model mode only, 8 MiB minus 256 KiB for encoded images.

**Edge cases** — Claude resumes by cwd even without images (line 7). Request recursive 0700 mkdir. Under that cwd, use private `mkdtemp`, indexed png/jpg/webp names and exclusive 0400 writes of decoded bytes. Lines 15–33 assume upstream bounds. Enforce 4 images, 25 MiB each and 100 MiB total before writing in Jini. Use `stageEmpty` for documents alone. Remove only the batch on partial failure, prelaunch failure or settlement including Stop, after any `:fresh` retry (cli.ts:264–312). Cleanup rejection can mask the original error.

**Tests** — `apps/agent/tests/cli-runtime.test.ts:414–485` runs “receives scoped images and removes them after the run” and “receives a scoped document path and removes its private copy on Stop” prefixed with `codex` and `claude`. It also covers “cleans a partially written image batch and never uses caller paths as filenames” and “removes staged images when bridge setup fails before any CLI launch”. `apps/agent/tests/cli-resume.test.ts:187–208` has “uses an explicit concrete Claude model and the same cwd with or without attachments”. `apps/server/tests/owner-api.test.ts:779–794` “checks canonical attachment totals and rejects image batches that exceed the model broker before launch” asserts both count and model byte refusals. Gaps — standalone byte/count checks, directory permissions, cleanup failure precedence, and cross-scope cwd isolation.

**Delete after swap** — Remove `cli-attachments.ts` and its three exports. Retarget `cli.ts:17,20,36,267–268,292–300` and the direct partial-failure test at `cli-runtime.test.ts:4,469`. Keep document failure cleanup and the outer `finally`, plus the upstream schemas and grant resolver.

**Suggested Jini home** — `@jini-ai/agent-runtime`, Node CLI workspace and attachment staging.

## 3. Chart defaults across color-vision modes

**Source** — `content/plugins/charts-echarts/src/options.ts:6–50,52–98,171–183,211–219`, `src/provider.ts:58–65,88–116` in the same package, generated `0.1.0/client/provider.js:39` and `0.1.0/jini.plugin.json:32–37`, and `handoffs/charts-echarts-default/README.md:1–12` with light/dark images. `21028ed5f` changed ECharts defaults, its generated artifact and the handoff. OM's Recharts distribution is `content/plugins/charts-recharts/0.1.0/client/provider.js:63` (shared token consumption) and `jini.plugin.json:1–36` in that distribution.

**Keep** — Existing `chartOption(input: OptionsInput): EChartsOption`. `type OptionsInput = { spec: Spec; theme: ChartRenderInput['theme']; element: HTMLElement; initial: boolean; lineY: (input: { value: number }) => number }`, with `type Spec = Pick<ChartSpec, 'kind' | 'categoryKey' | 'title' | 'axes' | 'format'> & { data: Record<string, unknown>[]; series: { key: string; label?: string; color?: string }[] }`. The transferable data is six ordered defaults per mode. Light `#007A52 #284971 #A28B15 #9132AF #74351B #3394C1`. Dark `#35D29C #909AEA #E2AA1D #EABEF4 #EA643D #328F8F`.

Proposed shared `chartPalette(required: { mode: 'light' | 'dark' }): readonly string[]`. Canvas color resolution remains renderer-local.

**Stays in OM** — App theme tokens, accent, and packaging/activation policy. Use host-provided `ChartRenderInput['theme']` tokens and the mount element. `apps/studio/src/themes/charts.css:1–16` overrides slots 1–3 with `var(--jini-accent)`, `#5fa8ff`, `#a78bfa`.

**Edge cases** — Source comment at lines 6–7 requires hue/lightness separation under protanopia, deuteranopia and tritanopia, accent first, and ≥3:1 contrast on the corresponding base surface. These are checks on defaults. Auto checks only the closest `[data-color-scheme]` (including self). Absent or invalid values fall through to OS preference, then light. Explicit mode wins. Token priority is `--jini-chart-N`, `--jini-chart-default-N`, then the slot-1 `--om-accent-text` if present, then the literal. Color resolution uses the element's owning document for canvas (line 25). Cartesian series cycle unless explicitly colored. A supplied pie color replaces swatch one. Heatmap spans surface to swatch one.

**Tests** — `content/plugins/charts-echarts/tests/provider.test.ts:51,64,90–103` covers “draws one nonnegative series as a donut with category labels and a total”, “maps every heatmap cell with stable row and column indices” and “updates kind, labels, format and theme; replaces old tokens”. `tests/artifact-provenance.test.ts:8` “ships a bundle built from the pinned Jini release, not an older schema”. Line 92 mocks computed color. Gaps — automated contrast, pairwise separation under each simulation, token-precedence and auto-mode assertions, and Recharts parity. The commit added no automated tests.

**Delete after swap** — Remove OM's `lightPalette` and `darkPalette` literals and replace `appearance`'s default lookup in `options.ts:8–9,37`. Keep `chartMode` (also used for axis/text defaults) and `color`. Regenerate the ECharts bundle and digest. Recharts is artifact-only here. Use the same export upstream.

**Suggested Jini home** — `@jini-ai/charts-echarts` and `@jini-ai/charts-recharts`, shared palette contract. Check first for shared theme code.

## 4. SQLite trace loader

**Source** — `apps/server/src/composition/sqlite-trace.ts:24–195`, `apps/server/src/composition/index.ts:19,160,211,401–402,643–645`, `apps/server/src/composition/assistant-trace.ts:12–104` (OM trace bridge), `apps/server/src/composition/serve.ts:36–46` (computed module loader).

**Keep** — Current `bindSqliteTrace(required: { config?: TraceInput; openSqlite: OpenSqlite; loadModule?: LoadModule; appDb: string; projectRoot: string; clock: ClockPort; env: Readonly<Record<string, string | undefined>>; ownerToken: string; sessionTokens: readonly string[] }): Promise<SqliteTrace | undefined>`. `type TraceInput = NonNullable<Extract<ReturnType<typeof traceConfiguration>, { ok: true }>['value']>`. `interface SqliteTrace { tracker: Tracker; assistant: AssistantTraceHost; dispose(): Promise<void> }`. `type OpenSqlite = (required: { path: string }) => Database.Database`. `type LoadModule = (required: { moduleUrl: string }) => Promise<Record<string, unknown>>`.

Proposed `loadSqliteTraceProviders(required: { input: { path: string; app: string; scenario: string; commit: string }; open: ReturnType<typeof traceOpener>; loadModule: LoadModule; exactSecrets: readonly string[]; onFailure: (input: { error: unknown }) => void }): Promise<{ sink: AiTraceSink; observability: ObservabilityPort; version: string; dispose(): Promise<void> }>`. `open({ path }: { path: string })` returns a connection with `exec(input: { sql: string }): void`, `run(input: Statement): number`, `query(input: Statement): Record<string, unknown>[]`, `transaction<T>({work}: {work: () => T | Promise<T>}): Promise<T>` and `close(): void`. `type Statement = { sql: string; params?: readonly (string | number | bigint | null | Uint8Array)[] }`.

**Stays in OM** — `traceConfiguration`, development/test opt-in via `OM_TRACE_PATH`, app/scenario/commit (git or `unknown` fallback), deduplicated boot/session and KEY/TOKEN/SECRET/PASSWORD env values (42–49), logger, reporter, tracker and assistant bridge. Inject the URL importer and dedicated opener. Reject aliases of the app DB at configuration and open.

**Edge cases** — Disabled tracing skips loading. Enabled tracing requires the injected importer (157–160). Alias checks use canonical paths, canonical parents for missing files, and device/inode for hard links (51–67,86). Validate plugin ID, tier, capability, two v1 declarations and entry SHA-256 before import (105–126). Capture only providers (line 130). Check port methods, initialize `sqlite_trace` for `ai_trace` then `observability`, require both, and settle acquired disposals before disposing the host even on partial failure (163–182,191–194). The provider owns the connection. Explicit `BEGIN IMMEDIATE` supports async migration and rollback reports both failures (lines 77–100).

**Tests** — `apps/server/tests/sqlite-trace.test.ts:121–172` “records the assistant run, model turns, tool call and returned incident in the SQLite timeline”, “refuses the application database as a trace destination before opening SQLite”, and “ignores the trace destination in production”. The alias test includes a hard link. Gaps — direct malformed manifest/digest, partial lease cleanup, and combined migration and rollback failure assertions.

**Delete after swap** — Replace manifest validation, capture and `hasMethods` (105–137), loader call (160), provider host and leases (163–166,170–182) and unused imports. Keep `traceOpener`, `rollbackTraceMigration` and both exports. Dispose the loader result on downstream construction failure and at shutdown.

**Suggested Jini home** — `@jini-ai/diagnostics`, SQLite trace provider loader. Check first against the existing `@jini-ai/provider-plugins/observability-sqlite-trace` integration.

## 5. Desktop server supervisor

**Source** — `apps/desktop/src/om-server.ts:1–234` (Apache-2.0 Tovu attribution at 1–4), `ports.ts:11–32`, `process-group.ts:1–29`, `composition/index.ts:5,139–150`, `main.ts:17,221–232` under the same app, and `apps/server/src/composition/serve.ts:175–177`.

**Keep** — `createServerSupervisor(required: ServerEffects & { nodeExecutable: string; serverEntry: string; stateRoot: string }, options: { bootTimeoutMs?: number; stopGraceMs?: number } = {}): ChildSupervisorPort`. `ServerEffects` has `platform: NodeJS.Platform`, `spawn(required: { nodeExecutable: string; serverEntry: string; env: Record<string, string> }): Child`, `signalGroup(required: { pid: number; signal: NodeJS.Signals | 0 }): void`, `schedule(required: { callback: () => void; delayMs: number }): () => void`, `now(required: Record<string, never>): number`. `ChildSupervisorPort` has `start(required: { child: "server" }): Promise<Outcome<ServerReady>>` and `stop(required: { child: "server" }): Promise<Outcome<void>>`. `ServerReady` has `studioUrl: string; channel?: ServerChannel; onExit(required: { listener: (outcome: Outcome<void>) => void }): () => void`; channel has `send(required: { message: object }): void` and `onMessage(required: { listener: (input: { message: unknown }) => void }): () => void`. `type Child = Pick<ChildProcess, 'pid' | 'stdout' | 'stderr' | 'exitCode' | 'signalCode'> & Pick<EventEmitter, 'once'> & Partial<Pick<ChildProcess, 'send' | 'connected'> & Pick<EventEmitter, 'on' | 'off'>>`.

Proposed `createChildSupervisor<R>(input: Pick<ServerEffects, 'signalGroup' | 'schedule' | 'now'> & { spawn(): Child; parseReadyLine(input: { line: string }): R | undefined; bootTimeoutMs?: number; stopGraceMs?: number }): { start(): Promise<{ ready: R; channel?: ServerChannel; onExit(input: { listener(error: Error): void }): () => void }>; stop(): Promise<void> }`.

**Stays in OM** — Retain `parseReady(required: { line: string }): Outcome<string>` behind the callback. Ignore unrelated lines, reject malformed `OM_READY ` JSON, accept only `studioUrl` (HTTP 127.0.0.1, positive port, no credentials, ≤2048 chars). Map errors to OM outcomes. Keep IPC meanings, desktop lifecycle, command and dev loader. Despite line 194, line 206 sets five variables. Main adds login/dev/trace overlays and overrides `OM_PORT`. Inject `createSignalGroup(required: ProcessGroupEffects): ServerEffects["signalGroup"]`.

**Edge cases** — Split UTF-8 stdout on LF, bound even noise to 4096 characters before trimEnd, drain stderr privately. Replay exit to late subscribers. Missing pipes, prior exit, spawn failure and 60 s timeout fail boot. Cleanup failure takes precedence. Shared start/stop, Stop cancels pending readiness, no restart. Drop IPC sends after disconnect (51–148). No PID skips signaling. Poll every 50 ms for reaping and ESRCH, TERM with 5 s grace then KILL with 1 s verification (150–191,206–229). POSIX targets the negative PID. Windows probes only the parent and uses `taskkill /T /F` for either signal (128 → ESRCH).

**Tests** — `apps/desktop/tests/om-server.test.ts:81–265` includes “shares startup, exposes readiness, reaps on repeated stop, and replays exit”, “uses only explicit sandbox env and spawns once for split readiness”, “accepts a complete stdout line at the buffer limit”, “bounds a newline-free stdout buffer”, “times out boot and reaps without leaking stderr diagnostics”, “stop during boot wins over a subsequent readiness line”, “parent exit does not skip SIGKILL of a surviving descendant group”, and “group signal failure is reported rather than claiming cleanup succeeded”. `process-group.test.ts:5–38` also covers “signals the negative pid so the whole detached group receives it” and “probes with signal 0 on the pid itself and never runs taskkill”. Gaps — IPC delivery, message unsubscribe and disconnect, and live Windows tree cleanup.

**Delete after swap** — Keep `om-server.ts` as the readiness and spawn adapter. Replace `Child` with the shared type and remove `Owned`, `watchChild`, `childChannel`, `signalOwned`, `waitGone`, `stopOwned`, `noGroup` and local state behind `createServerSupervisor` (`composition/index.ts:150`). If sidecar exposes tree signaling, remove `process-group.ts` and retarget `main.ts:17,225–229` and `process-group.test.ts:2`. Retain OM protocol tests.

**Suggested Jini home** — `@jini-ai/sidecar`, supervisor and owned process tree. Check first for the Tovu-derived host implementation.

## 6. Desktop rotating log

**Source** — `apps/desktop/src/desktop-log.ts:1–54`, `apps/desktop/src/main.ts:22,42–61`.

**Keep** — `createDesktopLog(required: { files: LogFiles; directory: string; now: () => Date }, optional: { maxBytes?: number; keep?: number } = {}): DesktopLog`. `LogFiles` has `makeDirectory(required: { path: string }): void`, `append(required: { path: string; text: string }): void`, `size(required: { path: string }): number`, `rename(required: { from: string; to: string }): void`, and `remove(required: { path: string }): void`. `DesktopLog` has `readonly path: string` and `info(required: { message: string }): void`, `error(required: { message: string }): void`.

Proposed `createRotatingFileSink(input: { files: LogFiles; directory: string; filename: string; now: () => Date; maxBytes?: number; keep?: number }): DesktopLog`.

**Stays in OM** — Electron log path, `app.log`, folder action, messages, clock and synchronous fs (0700 directory, 0600 file, stat error → 0, forced removal).

**Edge cases** — Local only (1–3). Strip trailing separators, retry failed lazy mkdir, indent LF/CRLF continuations, prefix ISO time and INFO/ERROR. If file bytes plus UTF-16 `text.length` exceed 1,000,000, drop `app.3.log` and shift descending before append. Ignore intermediate rename errors. Other failures can lose the entry, including rotation of a missing file on a first oversized write (22–50). Propose UTF-8 counting and allowing one oversized record in an empty file.

**Tests** — `apps/desktop/tests/desktop-log.test.ts:18–41` “creates the logs directory once and writes timestamped lines to app.log”, “rotates past the size limit, keeps a bounded number of files and drops the oldest”, “never throws when the disk fails”. Gaps — multibyte rollover, equality at the threshold, single oversize entry, and partial rotation/next-write recovery.

**Delete after swap** — Delete `desktop-log.ts` and its three exports. Replace `main.ts:22,43–53` and retarget `desktop-log.test.ts:2,20,30,39` (flatten options). Keep Electron-specific action and logging call sites.

**Suggested Jini home** — `@jini-ai/diagnostics`, log sink. Check first.

## 7. Process grouping and warnings

**Source** — `apps/server/src/diagnostics-memory.ts:1–139` is the live grouping and warning code. `apps/server/src/composition/index.ts:87,432–434` supplies roots and probes. `packages/contracts/src/diagnostics/index.ts:6–29` is the OM wire shape.

**Keep** — `createMemoryMonitor({ ports }: { ports: MemoryPorts }): { get({ panelOpen }: { panelOpen: boolean }): Promise<MemorySnapshot> }`. `type MemoryPorts = { appPid: number | null; serverPid: number; agentPid(): number | null; platform: NodeJS.Platform; listUsage(): Promise<readonly ProcessUsage[]>; samplePrivateMemory?: PrivateMemorySampler; now(): number }`. `pollInterval({ panelOpen, platform }: { panelOpen: boolean; platform: NodeJS.Platform }): number` is app cadence.

Proposed `createProcessSampler<K extends string>(input: { memoryWarnBytes: number; cpuWarnPercent: number; consecutive: number }): { sample(input: { at: number; rows: readonly MemoryUsage[]; groups: readonly { id: K; root: number | null; excludeRoots: readonly number[] }[]; excludePids: ReadonlySet<number> }): { groups: ProcessGroup<K>[]; total: MemoryMetrics } }`. `ProcessGroup<K>` generalizes `MemoryGroup` IDs and root roles to `K`.

**Stays in OM** — Supply App minus Server, Server minus Agent, and Agent. Exclude `ps`, `top`, `footprint`, `powershell`, `powershell.exe` and `wmic.exe` with a parent in the server tree (11,84–99). Keep thresholds, clock, unavailable response, Jini `readDesktopMemory`, the 60 s private-memory cache and polling (open 5 s, Windows 10 s, collapsed 60 s).

**Edge cases** — One list per read. CPU per PID is rounded `100 × ΔCPU seconds / Δelapsed seconds`, clamped at zero with no upper cap. First or nonadvancing samples are null. Two consecutive ≥80% readings on one PID warn. Cooler/null resets the streak and vanished PIDs lose history. Omit empty groups, preserve mixed metrics, sum known CPU only (none → null), warn at ≥1,500,000,000 bytes per group. Total warnings reflect any group warning. List failure yields unavailable with null totals. See lines 28,49,66,84 and 102–138.

**Tests** — `apps/server/tests/diagnostics-memory.test.ts:22–79` “groups only OM processes into App, Server and Agent, leaves other apps and the sampling probe out”, “reports CPU as unavailable (null, never 0) until a second sample exists”, “warns at 1.5 GB per group, inclusive, and not below”, “warns on CPU only after two consecutive samples at or above 80 percent”, “omits the Agent group while no agent runs, and says unavailable when the process list cannot be read”, and “in web mode (no desktop app) the App group is absent and the server tree is the whole total”. Gaps — PID reuse, overlapping asynchronous reads, clock regression, sampler cache expiry and mixed metrics.

**Delete after swap** — In `diagnostics-memory.ts` remove `GroupId`, `Seen`, `Reading`, `withCpu`, `cpuSince`, `groupReadings`, `buildGroup`, `subtotal`, `metricOf`, `mixedMetric`, maps and `snapshot` aggregation once provided by the sampler. Retain the monitor adapter, polling/wire mapping and cache. Keep the composition call unchanged.

**Suggested Jini home** — `@jini-ai/sidecar`, CPU sampler. Check first against `@jini-ai/desktop-host/electron/memory-sampler`.

## 8. Calendar SQLite host store

**Source** — `apps/server/src/composition/calendar.ts:9–113`, `calendar-package.ts:7–48`, `serve.ts:25–34,179`, `index.ts:149–152,446–447,995–1010`, and `content/agent-plugins/calendar/package-source.json:1`. The SQLite store implementation is supplied by the registry package's `lib/sqlite-store.mjs`. The TODO at `calendar.ts:19–20` is stale. `apps/server/package.json:22` pins 0.7.21 and the declaration is present.

**Keep** — `type CalendarSqlite = Pick<Database.Database, 'exec' | 'prepare'>`. `type CalendarPlugin = { manifest: unknown; modules: Readonly<Record<string, CalendarToolModule>>; createSqliteCalendarStore(required: { db: CalendarSqlite; workspaceId: string }): unknown }`. `type CalendarToolModule = { withWorkspace(required: { store: unknown; timeZone: string }): CalendarInvocation }`, `type CalendarInvocation = { invoke(required: { input: unknown; signal?: AbortSignal }): Promise<unknown> }`. OM `bindCalendarTools(required: { plugin: CalendarPlugin; db: CalendarSqlite; unit: UnitOfWork; timeZone: string }): Outcome<readonly OmToolDefinition[]>`.

Proposed public `createCalendarHost(input: { db: CalendarSqlite; maxStores: number }): { bind(input: { workspaceId: string; timeZone: string; tool: CalendarToolModule }): CalendarInvocation }`.

**Stays in OM** — SHA-256 hex of authenticated JSON `[ownerId, workspaceId]`, native handle and `UnitOfWork`, trust verdict/add-on activation, `om_` tool names, input bounds, error mapping, read-before-delete review, and owner-only page integration. Run binding, invocation with signal and Outcome mapping inside #10’s single transaction so denials roll back.

**Edge cases** — Synchronous statements and first-use table creation need the same exclusive FIFO lease and open transaction (calendar.ts:65–72,79–92). The map refreshes hits and evicts the oldest above 64 (79–88). Unbound tools refuse (12). Plugin validates individual fields, while OM enforces a 16 KiB envelope (lines 35–37). Absent declaration skips loading. Broken declared modules fail boot. Full manifest errors surface at catalog projection. Trust gates tools and page (calendar-package.ts:19–26, index.ts:995–1010).

**Tests** — `apps/server/tests/calendar.test.ts:65–130,217–235` includes “binds one store per owner and workspace, reuses it, and runs every store call inside the open transaction”, “reviews a delete with the stored event title before the destructive call”, “rejects oversized or non-object input before reaching the plugin”, “builds the boot port from the installed package when declared”, “loads nothing unless Open Marketing bundles the Calendar”, and “fails boot for a declared package with a malformed tool module”. Gaps — LRU eviction, real SQLite isolation/lazy schema rollback, and concurrent owners.

**Delete after swap** — Replace `storesMax`, map and `storeFor` (39,79–90) with the per-connection binder. Replace local tool/store types, `storeSchema` and the deep store import (`calendar-package.ts:4,13,42,45`). Update the `CalendarPlugin` fixture and module map (`calendar.test.ts:41,206`). Keep `bindCalendarTools`, transaction, loader validation and boot wiring. No store SQL to delete.

**Suggested Jini home** — Check first, `@jini-ai/agent-plugins/calendar` storage port and existing SQLite adapter.

## 9. Report CSV

**Source** — `apps/server/src/composition/report-csv.ts:1–30` and `saved-reports.ts:9,136–149` under the same directory.

**Keep** — `type CsvColumn = { key: string; label: string }`. `type Cell = unknown`. `type Row = Readonly<Record<string, Cell>>`. `csvCell(required: { value: Cell }): string`. `reportCsv(required: { columns: readonly CsvColumn[]; rows: readonly Row[] }): string`.

Proposed `encodeCsv(input: { columns: readonly CsvColumn[]; rows: readonly Row[] }): string` for both #9 and #11. Keep cell encoding private.

**Stays in OM** — Report lookup, scope policy, category first then unique series in chart order, labels, sanitized 80-character basename, row count, HTTP/tool handling and persistence. Supply already-ordered columns and rows to the pure writer.

**Edge cases** — Formula prefixes `= + - @ TAB CR` trigger an apostrophe before the original text if matched raw or after `trimStart()` (7–20). Quoting alone is insufficient. Finite negative numeric cells stay numbers. Null/undefined/non-finite numbers emit empty cells, booleans stringify, and JSON-compatible structured values serialize before escaping. Double quotes are doubled and fields with comma/quote/CR/LF are quoted. Headers use the same sanitizer. CRLF separates lines and terminates output (lines 23–29). Require serializable values. `JSON.stringify` may throw or return undefined.

**Tests** — `apps/server/tests/reports-audience.test.ts:36–59` “neutralizes spreadsheet formulas, quotes separators, and keeps numbers numeric” and “pins a chat chart, lists it, exports CSV, and refuses a stale edit” cover formula/quotes and export output. Gaps — hostile headers, embedded CRLF, missing fields, booleans/non-finite values and unsupported serialization.

**Delete after swap** — Delete `report-csv.ts` and its three exports. Change `saved-reports.ts:9,146` and migrate `reports-audience.test.ts:8,36–42` to encoder tests. Keep OM saved reports.

**Suggested Jini home** — Check first, `@jini-ai/file-processor/csv`.

## 10. OM database transaction facade

**Source** — `packages/om-db/src/transaction.ts:1–196`, `ports.ts:3–49`, `sqlite.ts:1–188`, `index.ts:1–4` under the same package, `packages/contracts/src/index.ts:35–49`, and `apps/server/src/composition/database.ts:7–35`.

**Keep** — `withTransaction<T>({ pool, work }: { pool: PgPool; work: (tx: PgQueryable & SqlSession) => Promise<T> }, { statementTimeoutMs = 30000, lockTimeoutMs = 5000, observer }: TransactionOptions = {}): Promise<T>`. `interface TransactionOptions { statementTimeoutMs?: number; lockTimeoutMs?: number; observer?: PgObserver }`. `PgObserver = (event: PgEvent) => void`. `PgEvent` fields are `operation: 'connect' | 'query' | 'release' | 'transaction'; status: 'started' | 'succeeded' | 'failed'; errorClass?: string`. `PgPool` has `kernel?: KyselyKernel<unknown>; connect(): Promise<PgClient>`. `PgClient extends PgQueryable` has `release(required: { destroy?: boolean }): void`. `PgQueryable.query<Row extends Record<string, unknown> = Record<string, unknown>>(required: { text: string; values?: unknown[]; script?: true }): Promise<QueryResult<Row>>`. `QueryResult<Row>` has `rows: Row[]; rowCount: number | null`. `createSqlitePool(required: { database: Database.Database; kernel: SqliteKernel<unknown> }): SqlitePool`.

Proposed `runTransaction<T>(input: { pool: PgPool; work(input: { session: PgQueryable & SqlSession }): Promise<T>; rollbackIf(input: { value: T }): boolean; observer?: PgObserver }): Promise<T>`.

**Stays in OM** — `PgFoundationError` and code mapping, canonical `SqlSession`/`UnitOfWork`, trusted migration script admission and DB setup/ownership. Supply the owning `KyselyKernel`, observer and structural `ok === false` predicate. Keep the checked driver bridge and one pool for #8, root transactions and pre-lane autocommit reads (database.ts:26–33). No second queue or BEGIN for those reads.

**Edge cases** — Reject nondefault timeouts and missing kernel before leasing (4–7,44–53). FIFO waiters recheck closed/quarantined/foreign transactions. Nested roots fail fast (sqlite.ts:129–184). Successful results commit, throws roll back and failed Outcomes return only after verified rollback. Nested session work joins and the outer result decides. Retained sessions reject both queries and nested transactions. Uncertain commits and failed rollbacks quarantine the handle. Never retry the body. Clean begin/body failures permit reuse. Preserve combined rollback causes and distinguish `release_after_commit` from `release_after_failure` (83–96,110–129,132–188). Observer errors have no effect and events contain allowlisted error classes only (lines 13–43,190–196).

**Tests** — `packages/om-db/tests/bridge.test.ts:56–130,166–398` includes “commits success and rolls back the original returned Outcome”, “joins the same session; the outer caller can handle a nested denial or throw”, “rejects overlap and both retained session entry points”, “quarantines a failed kernel rollback after %s and retains both causes”, “preserves %s precedence when release also fails”, “rejects timeout overrides before acquiring a lease”, “preserves committed rows and quarantines an uncertain COMMIT without retry”, “retains COMMIT failure when the kernel rollback also fails”, “queues concurrent roots FIFO on one handle, commits each alone, and fails a nested root fast”, and “reports only an allowlisted underlying error class”. `sqlite-fixture.test.ts:27` “joins OM and Jini writes, rolls back denials, and expires both session entry points”. Release cases include denial, throw and commit. Gap — autocommit reads queued with transactions during shutdown.

**Delete after swap** — Remove `observed`, `emit`, `assertActive`, `instrumentClient`, the connect/release orchestration, `OutcomeRollback`, `kernelTransaction`, `kernelBody`, and `releaseClient` when the shared facade owns those operations. Keep `withTransaction` and `TransactionOptions` in `transaction.ts` as the OM compatibility boundary. Keep limits, denial predicate and OM error mapping. Callers at `sqlite.ts:158` and `database.ts:21` stay unchanged. `sqlite.ts` still owns FIFO and quarantine.

**Suggested Jini home** — Check first, `@jini-ai/sqlite` or `@jini-ai/db/kernel` (OM already injects its SQLite kernel).

## 11. Spreadsheet engine and persistence ports

**Source** — `content/agent-plugins/spreadsheets/` and `apps/server/src/composition/spreadsheets.ts` are absent from this main tree and have no path history reachable from it. Searches for Arquero and spreadsheet operation/binding names found no relocated engine in tracked OM source. The existing adjacent interfaces are `apps/server/src/composition/saved-reports.ts:15–39,49–57,72–87,151–167` and `features/media-library/src/types.ts:47–63`.

**Keep** — No OM engine signatures.

Proposed `evaluateSheet<Plan>(input: { rows: readonly Row[]; plan: Plan; signal?: AbortSignal }): { columns: readonly CsvColumn[]; rows: readonly Row[] }` with a plugin-defined, validated shape/derive/aggregate plan. Keep evaluation pure. Use #9’s `encodeCsv` for export.

**Stays in OM** — Scope, permissions, Library and report persistence, refresh sources and revision checks. `bindSavedReports(deps: SavedReportsDeps): SavedReports` exposes `save(input: Scope & { value: z.infer<typeof saveInput>; operationId?: string }): Promise<Outcome<SavedReport>>` with `Scope = { context: CallContext }`. Proposed plugin callbacks `saveDocument(input: { name: string; bytes: Uint8Array; mediaType: string; operationId?: string; signal?: AbortSignal }): Promise<{ id: string }>` and `saveReport(input: { name: string; spec: ChartSpec; operationId: string; signal?: AbortSignal }): Promise<{ reportId: string; revision: number }>`.

**Edge cases** — OM validates bounded chart input against Jini’s schema, limits refresh columns, requires a stable operation ID for creates and checks revision on edits (saved-reports:15–25,49–57,72–87). Proposed engine fixtures cover operation order, unknown columns, nulls/empty groups, bounds, rejection of executable expressions and cancellation before saves.

**Tests** — No spreadsheet engine tests found. `apps/server/tests/reports-audience.test.ts:46–83` “pins a chat chart, lists it, exports CSV, and refuses a stale edit”, “rejects a spec Jini cannot draw and a refreshable report with non-refreshable series”, and “refreshes a sourced report from saved campaign results over a rolling window” cover only the report port. Gaps — all engine behavior and both plugin port integrations.

**Delete after swap** — Zero verified OM deletions or spreadsheet call-site changes on main. Hook up the future Jini plugin through the two OM host ports.

**Suggested Jini home** — Check first, Jini documents/spreadsheets agent plugin.

## 12. Browser-build chat secret shape

**Source** — `packages/contracts/src/values/chat-secret-shape.ts:1–121` and `packages/contracts/src/index.ts:65–66`.

**Keep** — `type ChatTextRedaction = { readonly text: string; readonly secretRedacted: boolean; readonly count: number }`. `type ChatTextRedactor = (required: { readonly text: string }, optional?: { readonly secretField?: boolean; readonly safeIds?: readonly (string | RegExp)[] }) => ChatTextRedaction`. `mayHoldToken(required: { text: string }): boolean`, `holdsOpaqueToken(required: { text: string }): boolean`, `oneWordLineRuns(required: { text: string }): readonly (readonly string[])[]`, `wrappedWordRuns(required: { text: string }): readonly (readonly string[])[]`, and `redactKeepingSafeIds(required: { text: string; redact: ChatTextRedactor }, optional: { secretField?: boolean } = {}): ChatTextRedaction`.

Proposed browser-safe `inspectToken(input: { text: string; mode: 'cheap' | 'strict' }): boolean`, `tokenRuns(input: { text: string; mode: 'lines' | 'wrapped' }): readonly (readonly string[])[]` and one counted `redactUserText(input: { text: string; secretField?: boolean; preserveReadableIds?: boolean; pii?: 'none' | 'cards' }): ChatTextRedaction` shared with #18.

**Stays in OM** — Input caps, connection-card matching (wrapped runs only if no direct matches), secure paste, draft/send gates, refusal policy and selection of the chat redaction profile. Keep IDs chat-specific and browser wrapping separate.

**Edge cases** — Cheap gate accepts ≥40 nonspace or joined characters. Strict scan strips URLs, splits absolute/home paths and exempts readable slugs or prefixed hex/UUIDs unless prefixes look secret or lack vowels. For ≥40-character words check hex with digits and letters, mixed runs ≥32 with ≥30% class changes, or single-case runs ≥32 with word entropy ≥3.8 (7–63). Strict joins require nonfinal pieces ≥8 for one-word lines or ≥16 for spaced text, skip safe IDs/UUIDs and test only hex/mixed (65–102). Secret fields bypass shielding. Leave IDs after secret labels (32-character lookback) exposed to the redactor. Shield other eligible IDs with unique placeholders, pass `safeIds: []` and restore survivors only. Preserve both flag and count (103–121).

**Tests** — `packages/contracts/tests/chat-secret-shape.test.ts:11–81` has “finds one-word line runs and skips prose lines”, “does not gate ordinary prose”, “keeps prefixed ids and still removes other long words”, “never restores an id after %s”, “does not touch credential-shaped prefixes”, “survives text that already holds the stand-in”, and “sends labelled secret answers straight to the redactor”, plus parameterized shapes. `apps/studio/tests/session.test.ts:18–23` “masks a wrapped Base64 token without masking a readable campaign ID” asserts the UI-facing `secretRedacted` result. Gaps — browser export verification and mixed multi-redaction counts through shielding and restoration.

**Delete after swap** — Remove `chat-secret-shape.ts` and seven barrel exports (65–66). Adapt Studio `features/chat-run/model/{session.ts:4–5,456–463,586,979,chat-page-controls.ts:3,116}` and `widgets/om-chat/{token-paste.hooks.ts:7,32,dock-draft.hooks.ts:7,73}`. Update server `integration-connection-card.ts:7,173–174` and `inbound/owner.ts:13,529`. Retarget the direct strict scan in `development/scripts/translate-i18n.mjs:11,60` and move shape tests. Preserve host callback ABIs.

**Suggested Jini home** — `@jini-ai/core` redaction, browser and server entrypoints. Check first for existing opaque-shape and safe-ID hooks.

## 13. Versioned credential sealer

**Source** — `features/credentials/src/sealer.ts:1–108`, `ports.ts:20–27`, `types.ts:19–23`, `rules.ts:7–8,24,36–56` in the same feature, and `apps/server/src/composition/index.ts:58,698–707,721`.

**Keep** — `createCredentialKeyring(required: { loadMaster: (required: { configuration: KeyringConfiguration }, optional?: CallOptions) => Promise<Outcome<Uint8Array>> }): KeyringPort`. `createAesGcmSecretSealer(required: { keyring: KeyringPort; configuration: KeyringConfiguration; randomBytes: (required: { size: number }) => Uint8Array }): SecretSealerPort`. `KeyringPort.resolve(required: { configuration: KeyringConfiguration; version: number }, optional?: CallOptions): Promise<Outcome<Uint8Array>>`. `SecretSealerPort.seal(required: { reference: CredentialReference; plaintext: string }, optional?: CallOptions): Promise<Outcome<SealedSecret>>` and `open(required: { reference: CredentialReference; secret: SealedSecret }, optional?: CallOptions): Promise<Outcome<string>>`. `type SealedSecret = { readonly ciphertext: string; readonly version: number; readonly aadDigest: string }`. `KeyringConfiguration` holds readonly `hkdfSalt`, `envVarName`, `keyFilePath` strings. `CredentialReference` holds readonly `scope: Scope`, `connectionId: string`, `version: number`.

Proposed `createVersionedSecretSealer(input: { loadMaster(input: { signal?: AbortSignal }): Promise<Uint8Array>; salt: string; info(input: { version: number }): string; randomBytes(input: { size: number }): Uint8Array }): { resolve(input: Key): Promise<Uint8Array>; seal(input: Key & { aad: string; plaintext: string }): Promise<SealedSecret>; open(input: Key & { aad: string; secret: SealedSecret }): Promise<string> }` with `type Key = { version: number; signal?: AbortSignal }`.

**Stays in OM** — Scoped SQL, broker, plugin configuration, env/file permissions, entropy, validation and typed Outcome/abort mapping. Adapt the factory to both service ports. Preserve salt `io.github.ainsep.openmarketing.credentials.v1`, info `om.credentials.key.v1:<version>` and exact AAD JSON `["om.credentials.aes-gcm.v1",ownerId,workspaceId,connectionId,version]`.

**Edge cases** — Versions 1–2147483647, 32-byte master and HKDF-SHA256 output, no ambient I/O. Seal nonempty plaintext ≤65536 UTF-8 bytes (10–55). Preserve `gcm1.nonce.tag.ciphertext` in canonical unpadded base64url. Check version and SHA-256 hex AAD digest before key lookup. Require 12-byte nonce and 16-byte tag, split/rejoin Jini’s trailing tag and fail closed. Copy derived bytes, enforce exact purpose/key ID, refuse signing and avoid double derivation (59–108).

**Tests** — `features/credentials/tests/sealer-compatibility.test.ts:21–34` “opens the old format and produces byte-identical ciphertext for fixed entropy” and “rejects noncanonical base64, short nonces and truncated authentication tags”. `sealer.tdd-1201.test.ts:35–155` includes “derives stable, distinct keys for seeded credential versions”, “enforces the UTF-8 capacity at the exact byte boundary”, “preserves a typed key resolution failure while opening”, and “refuses a modified authentication tag and still opens the intact envelope”. `apps/server/tests/credentials.gaps-1201.test.ts:167` “refuses a sealed token copied into another workspace even with the same connection ID”. Gap — end-to-end rotation using persisted mixed-version rows via the swapped boundary.

**Delete after swap** — Remove `sealer.ts` and the two re-exports at `features/credentials/index.ts:7` after the Jini API can be bound directly using the OM compatibility callbacks. Retarget `apps/server/src/composition/index.ts:58,698–707,721` and imports in `tests/{acceptance,token,refresh-regressions,sealer-compatibility,sealer.tdd-1201,contract/adapters}.test.ts` under the credentials feature, plus `apps/server/tests/{credentials.gaps-1201,integration-connection-card,integrations,site-guide}.test.ts`. Keep `ports.ts`, `types.ts`, `rules.ts` and `sql.ts` for OM.

**Suggested Jini home** — Check first, `@jini-ai/platform/secrets` over the existing `AesGcmSecretSealer`.

## 14. Development E2E harness

**Source** — `development/e2e/run.mjs:12,37–107,127–473`, `budget.mjs:3–72`, `cli-lock.mjs:16–108`, `claude-lock.mjs:13–113`, `agy-lock.mjs:14–186`, `opencode-lock.mjs:15–102`, `live-cli.mjs:7–10,24–41,129–168`, `evidence.mjs:7–126`, `picker-fixture.mjs:12–90`, `server.mjs:17,179`, `scenario.mjs:9,22,176,217`, `chat.mjs:5,124–130`.

**Keep** — JavaScript only. `run.mjs` has no exported factory. Budget exports `caps`, `laneClocks({ options })`, `startClock({ name, minutes, now = Date.now() })`, `stopClock({ name })`, `assertWithinClocks({ now = Date.now() } = {})`, `turnCount({ runs })`, `assertTurnBudget({ runs, limit = caps.turns })`, `caseDiagnostic({ summary, details, fail })` and `summaryTable({ rows: entries })`. `assertCliArgs`, `assertClaudeArgs`, `assertAgyArgs` and `assertOpencodeArgs` each take `{ argv: string[] }`. Launchers are `launchCodex({ binary, base, codexHome })`, `launchClaude({ binary, base, host, claudeHome })`, `launchAgy({ binary, base, host })` and `launchOpencode({ binary, base, host })`.

Proposed `runCases<C>(input: { cases: readonly C[]; lane: 'scripted' | 'live' | 'liveCli'; attempts: number; requiredPasses: number; caps: { turns: number; scenarioMinutes: number; jobMinutes: number }; attempt(input: { item: C; index: number; check(): void; checkTurns(input: { runs: readonly { calls: readonly unknown[] }[] }): number }): Promise<Attempt>; report(input: { item: C; results: readonly Attempt[] }): Promise<void> }): Promise<{ failed: boolean }>` with `type Attempt = { pass: boolean; hard: boolean; budget?: boolean; micros?: number; detail?: string }`. Scope clocks to the runner.

Proposed `createCliLock(input: { runtime: 'codex' | 'claude' | 'agy' | 'opencode'; model: string; effort?: string; excludedPort: number }): { check(input: { argv: string[] }): void; launch(input: { binary: string; base: string; host: string; codexHome?: string; claudeHome?: string }): void }`. Propose `createEvidenceReader(input: { open(input: { db: string; readonly: true; timeout: number }): Pick<Database.Database, 'prepare' | 'close'> }): { query: typeof query; rows: typeof rows; matches: typeof matches; assertCalls: typeof assertCalls; dig: typeof dig }` over the current JS helpers and `pickerFetch(input: { fetch: typeof fetch; path: string; inventory(): unknown; assertLoopback(input: { address: string }): void }): typeof fetch`.

**Stays in OM** — Scenarios, `fake-services/`, flags, app setup/exercise/cleanup, routes, selectors, picker inventory and persistence witness, coverage, model/lock profiles, pricing, tracked failures, evidence policy and app SQL (`usage`, `runIds`, `runRecords`, events and operation receipts). Skip live HTTP without `OM_E2E_MODEL_KEY`, live CLI in CI without `SUBQ_API_KEY` (run:366–376).

**Edge cases** — Live lanes count calls plus one reply per run (25 max), with 15 minutes across attempts and 60 minutes per live CLI job. Expire at equality (budget:3–49). HTTP runs five attempts, CLI one or five. Require four passes for five. Hard failures or spend cap stop repetitions. Quarantine only matching scripted soft failures (run:236–254,338–364,406–450). Capture failure view, close session, preserve redacted stderr and evidence before scratch removal (263–319). SQLite uses writer’s library, read-only 1 s timeout, materialize and always close. Match partial objects, exact arrays and ordered subsequences (evidence:7–22,69–91).

Codex checks existing auth, isolated sessions/SQLite, no API key and one fixture MCP. Claude uses real HOME for auth/run, private MCP config and restricted tools. Agy checks scoped stdio and sandbox. OpenCode isolates HOME/XDG, inherits `SUBQ_API_KEY` and checks exact model and HTTP config. Match launch receipts including `:fresh`. Fake loopback discovery only, verify automatic Codex then manual Claude saves, no approval or resubmit on reload (picker-fixture:27–71).

**Tests** — `development/tests/e2e-live-lane.test.mjs:8–59` “caps one cloud AI scenario at 25 turns”, “fails waits at the started scenario deadline and ignores stopped clocks”, “applies the AI-lane clocks only to live lanes, never to scripted CI runs”, and “locks OpenCode to the exact Savant model and no extra arguments”. `development/tests/codex-lock.test.mjs:51–69` “launches with the isolated Codex home and the legacy skills gate set to false in TOML” and “refuses a second MCP server even with otherwise valid staged settings”. `development/e2e/scenarios/41-picker.json` drives the real picker. `fix9/fixtures/rehearsal.test.mjs:170` under E2E covers “picker 41 variant reports a failed probe, then Rescan saves the exact installed model”. `claude-bridge-check.mjs` and `agy-bridge-check.mjs` are executable witnesses. Gaps — isolated runner/collector contract, concurrent clock independence, and dedicated picker fixture and native launcher contract suites.

**Delete after swap** — Replace `budget.mjs` imports in `run.mjs:12`, `environment.mjs:11,60`, `scenario.mjs:9,176`, `chat.mjs:5,130` and tests, then remove it. Delegate repetition and generic verdict/reporting in `run.mjs:338–364,406–434`. Replace generic checks/launchers in all four locks, retaining OM profiles. Update `live-cli.mjs:7–10,35–40,162–168`, dynamic URLs in `claude-bridge-check.mjs:16`, `agy-bridge-check.mjs:34` and `development/tests/codex-lock.test.mjs:8`, plus `e2e-live-lane.test.mjs:2,4`. Replace `evidence.mjs:7–22,69–91` with bound exports. Replace `picker-fixture.mjs:29–39` interception, keep `pickerWitness` and selectors. Dev-only.

**Suggested Jini home** — New dev-only `@jini-ai/testing` with runner, budget, CLI-lock, evidence and picker entrypoints.

## 15. Header-only image size

**Source** — `apps/server/src/composition/image-size.ts:1–54` and `addon-federation-generation.ts:14,271–275`.

**Keep** — `type ImageSize = { readonly width: number; readonly height: number }`. Propose the same single export `imageSize(required: { bytes: Uint8Array }): ImageSize | undefined`.

**Stays in OM** — Scoped Library asset read, 10,000,000-byte read cap and optional dimension attachment on the generation receipt. Pass the bytes to the pure function.

**Edge cases** — Header inspection only (lines 1–4). PNG ≥24 bytes with IHDR big-endian, GIF8 ≥10 little-endian. RIFF/WEBP ≥30 for all variants. Mask VP8 to 14 bits, add one to packed VP8L 14-bit or VP8X 24-bit dimensions. JPEG walks length-prefixed segments to first C0–CF except C4/C8/CC (44–52). Respect subarray offsets. Unknown, short, or zero-sized results return undefined. Format recognition is deliberately shallow and performs no full-file validation.

**Tests** — `apps/server/tests/image-size.test.ts:6–15` “reads intrinsic width and height from PNG, GIF, WebP and JPEG headers without decoding” covers VP8/VP8X, nonimage and zero width. Gaps — VP8L, sliced views, truncated and malformed segment/chunk lengths, JPEG fill/standalone markers and progressive SOF.

**Delete after swap** — Delete `image-size.ts` and both exports. Change `addon-federation-generation.ts:14,274` and `image-size.test.ts:2` to the Jini helper.

**Suggested Jini home** — Check first, `@jini-ai/media` or `@jini-ai/file-processor/image-size`.

## 16. OM federation additions

**Source** — `features/federation/src/{types.ts:47–50,service.ts:14–193,admission.ts:7–66,ports.ts:4–51,validation.ts:9–132,json.ts:14–115,registry.ts:8–77,adapters/jini-transport.ts:1–193,adapters/remote-result.ts:7–47,adapters/wire.ts:1–157}`. `apps/server/src/composition/{addon-federation.ts:21–537,addon-federation-node.ts:7–69,addon-federation-generation.ts:19–296}`. The live add-on bind is `apps/server/src/composition/index.ts:944–951`. It uses OM tool dispatch and the wrapped Jini transports. The standalone `createFederationHost` is exercised by feature tests and has no production app caller on main.

**Keep** — Live `bindAddonFederationSessions(required: Dependencies): Sessions` combines `ExternalMcpSessions` with catalog invalidation, transport, OAuth verification and definitions (28–35). OM wraps `createJiniHttpMcpTransport(required: JiniHttpTransportDependencies, optional?: { observer?: ObserverPort }): McpTransportPort`, `createJiniStdioMcpTransport(required: JiniStdioTransportDependencies, optional?: { observer?: ObserverPort }): McpTransportPort` and `listJiniHttpMcpTools(required: Pick<JiniHttpTransportDependencies, 'spec' | 'exchange' | 'bearerToken'>): Promise<unknown[]>`. Both use `type Binding = { connectionId: string; credentialReference: string; timeoutMs: number; clientInfo: McpClientInfo }`. HTTP adds `exchange`, `spec`, `bearerToken`. Stdio adds `openChannel: (required: { connectionId: string; credentialReference: string }, optional?: CallOptions) => Promise<McpStdioChannel>` (14–23). `parseRemoteResult(required: { input: unknown }): Outcome<z.infer<typeof remoteResultSchema>>` guards projection.

Propose one optional `guards` object on both Jini session inputs, with `beforeSend(input: { method: string; signal: AbortSignal }): void`, `metadata(input: { name: string; arguments: Readonly<Record<string, unknown>> }): Record<string, unknown>`, `validateReply(input: { method: string; result: unknown }): void` and `onHandoff(): void`. Check authority synchronously after async setup. Reject invalid correlated replies before normalization.

**Stays in OM** — Scoped admission, manifest grants/risk, names and schema overlays, jobs/checkpoints, exact approvals, durable dispatch and audit, OAuth, generation quotes/allowances and Media saves. Keep `createFederationHost(required: FederationHostDependencies, optional?: { observer?: ObserverPort }): FederationHost` and `admitCall(required: { dependencies: AdmissionDependencies; context: CallContext; call: ExternalToolCall }, optional?: CallOptions): Promise<Outcome<Admission>>` separate from live add-on dispatch. The standalone `FederatedDispatchGatePort.dispatch(required: { context: CallContext; call: ExternalToolCall; execute: (required: { isCurrent: () => boolean }) => Promise<Outcome<ExternalToolResult>> }, optional?: CallOptions): Promise<Outcome<ExternalToolResult>>` requires a durable single-use permit (ports.ts:30–38).

**Edge cases** — Standalone host freezes calls, rechecks admission, approval and credentials under the gate, audits intent before dispatch and maps failed completion audit to unknown. Ordinary reads/writes still cross the gate (admission:63, service:93–130). Live discovery is single-flight with on-demand 1–32 s backoff, ≤100 bindings, ≤100 active calls per binding, no tool-count cap. Invalidate on lifecycle change, refuse legacy SSE servers and credential-bound stdio (47–76). Resolve OAuth per exchange, reject ambiguity, re-list and compare schema/revision. Unknown effects default to write. Repeated stdio cursors fail, 15 s bounds unique cursors (addon-federation:37–43,89–115,170–234,264–266,398–415,423–457,495–506).

Node sets 32 MiB HTTP/stdio limits despite the 256 KiB comment (addon-federation-node.ts:11,26–55). Reject redirects and invalid UTF-8. Verify exact name/arguments. Attach only OM operation, correlation, trace, optional run ID and argument/plugin/schema digests. Check response ID, initialize and first SSE event, cap invocation replies at 300,000 bytes and results at 262,144 bytes/100 items. Keep structured JSON ahead of HTTPS link data, never fetch links. Close late opens and retain stalled ones against the cap. Valid `isError: true` means failed, unobserved post-handoff outcomes stay unknown, never replay (wire:35–110, remote-result:7–47, jini-transport:58–108). Pin the quoted request and submit once (generation:130,162,184).

**Tests** — `features/federation/tests/host.test.ts:66–141` includes “caller mutation during confirmation cannot change the card or outbound call”, “denies authority revoked during broker lookup at the final transport fence”, and “completion audit failure maps the dispatched result to unknown and prevents replay”. `jini-transport.test.ts:54,74,135,145,182,199` covers “revocation during the final asynchronous HTTP token lookup prevents tools/call”, “dispose fences an opening channel, closes its late result and permits a distinct reconnect”, “SSE results pass the same raw validation and metadata projection”, “rejects an invalid isError field before Jini can normalize it”, “mixed text and HTTPS resource link project without fetching”, and “maps a stalled post-handoff call to unknown without retry”. `apps/server/tests/addon-federation.test.ts:144,564,655,820` includes “a priced Higgsfield image shows one credit card, submits once, polls and saves to Media”, “discovery has no tool count cap: a plugin grant narrows the catalog and an operator server keeps every tool”, “schema drift after catalog discovery denies tool egress and retains no stale callable”, and “resolves saved OAuth at every exchange, follows reconnect and refuses disconnected discovery until reload”. Gaps — repeated cursor and a conformance test with Jini's proposed host hooks across both transports and durable OM gates.

**Delete after swap** — Conditional. Replace interception in `adapters/wire.ts` after both transports match. Keep OM metadata, binding checks and `mapRemoteResult`. Drop `waitForSession`, `waitWithinCall` and lifecycle duplication only after cancellation, late-close and cap parity. Replace `stdioCatalog` and `listJiniHttpMcpTools` only with equivalent listing. Retarget `features/federation/index.ts:8–9`, `addon-federation.ts:8–9,106–115,429–475,514–525` and transport tests. Keep server effects and all policy.

**Suggested Jini home** — Check first, `@jini-ai/mcp/federation` host hooks and strict projection.

## 17. Approval and picker state deltas

**Source** — Under `apps/studio/src/`, `features/approve/ui/{ApprovalCard.tsx:12–124,ApprovalCard.hooks.ts:8–130}`, `features/approve/model/{rules.ts:9–29,reconcile.ts:1–30}`, `widgets/om-chat/{ChatApproval.tsx:7–15,runtime.rules.ts:10–17,38–59,93–191,OMChatRuntime.hooks.ts:11–85,runtime-inventory.hooks.ts:7–22,OMChatPane.hooks.ts:237–254}` and `features/chat-run/model/session.ts:546–576,591–596,882–896`. OM only re-exports `resolveChatPaneSelection` (`shared/ui/admin-kit.ts:23,88`). No `buildConfirmationSurface` use found. Jini parity is unverified.

**Keep** — Approval `type CardStatus = 'pending' | 'submitting' | 'recorded' | 'done' | 'failed' | 'expired'`, plus card validity as a separate gate. `reconcileApproval(required: { api: StudioApiPort; runtime: StudioRuntime; operationId: string; expiresAt: number; signal: AbortSignal }): Promise<CardStatus>`. Picker `type Runtime = NonNullable<AssistantSettingsStatus['runtimes']>[number]`, `pickerSelection(required: { settings: AssistantSettingsStatus | null; runtimes: readonly Runtime[] }): ChatPaneAgentSelection`. `runtimeChoice(required: { selection: ChatPaneAgentSelection; runtimes: readonly Runtime[] }): { provider: string; model: string; effort?: string } | null`. `runtimeReadiness(required: { sample: boolean; status: AssistantSettingsStatus | null; selected?: Runtime; choice: ReturnType<typeof runtimeChoice>; t?: RuntimeText }): { ready: boolean; checking?: boolean; notice: string }`.

Propose single-object extensions to `buildConfirmationSurface` with `state: { status: CardStatus | 'invalid'; preview: boolean; humanOnly: boolean; disabled: boolean }` and `onDecision(input: { choice: string }): void`, and to `resolveChatPaneSelection` with `input: { agents: readonly ChatPaneAgent[]; eligibleIds: readonly string[]; persisted: ChatPaneAgentSelection | null; preview: boolean; discovery: 'pending' | 'settled' | 'failed'; save: 'idle' | 'pending' | 'failed' }` returning `{ selection: ChatPaneAgentSelection; state: 'preview' | 'unselected' | 'checking' | 'scanFailed' | 'unavailable' | 'staleModel' | 'saving' | 'saveFailed' | 'ready'; defaultCandidate?: ChatPaneAgentSelection }`.

**Stays in OM** — Spend/post/share review, safe card and digest checks, offered choices, refusal of broad spend/destructive approvals, trusted events, copy, submission, reconciliation, clocks and exposure tracking. Keep provider IDs, capabilities, sign-in diagnostics, rescan, `ifUnset`, ordered saves, rollback and retry in OM.

**Edge cases** — Invalid cards offer no choices. Expiry includes equality. Lock synchronously before submission. Success records a preview or awaits action. Failure stays locked until a fresh card. Only timeout (15 s) aborts and reconciles without replay. Check expiry before each read, wait up to 1 s between pending reads, accept only matching completed operations as done. Unreadable/mismatched or other terminal results fail. Keyed remount aborts work. Effect replay preserves exposure (hooks:12–35,43–68,80–112, reconcile:6–29).

Sandbox is unselected. Prefer eligible runnable CLI, wait for pending CLI discovery before automatic API fallback. An already selected ready API can run. Preserve scan failure, unknown authentication, unavailable CLI placeholder and runtime effort, stale model send block and first advertised effort fallback. Queue saves, send effort-only changes without a stale model, roll back failures and keep typing enabled during discovery/save (runtime.rules:38–59,108–179, OMChatRuntime.hooks:14–36, OMChatPane.hooks:243–245, session:546–576,591–596,882–896).

**Tests** — `apps/studio/tests/approval-card.tdd-1201.test.ts:146–256` includes “refuses unsafe broad spend authority without exposing the operation digest”, “records exactly one Allow from repeated keyboard and pointer decisions”, “keeps an unconfirmed card locked and accepts a deliberate decision on a fresh server card”, “aborts on the submission deadline and reads the operation instead of a late reply”, and “aborts an in-flight decision when the host replaces its card key”. `approval-ui.test.ts:113–165` covers exposure replay and expiry. `om-chat-runtime.tdd-1201.test.ts:73,112,306,314` includes “resolves a settled CLI discovery before saving its placeholder choice”, “keeps the manual runtime choice when the automatic selection is already saving”, “R20 keeps the sandbox picker unselected when the available CLI has no advertised model”, and “R21 presents the runtime effort options for an unavailable CLI without models”. `runtime-selection.tdd-1201.test.ts:120,141,165` covers visible rollback and queued edits. `chat-parity.test.ts:122,261,303` includes “allows a ready API model while a local CLI is still being discovered”, “serializes overlapping selection writes and does not send after the saves fail” and “saves a back-to-back model and effort on the latest model before sending”. Gaps — parity and a pending read straddling expiry.

**Delete after swap** — Conditional. Delegate disabled/status display at `ApprovalCard.hooks.ts:71–91` and `ApprovalCard.tsx:13–22`. Keep `reconcileApproval` until durable polling is supported. Replace duplicated choice/effort and readiness logic (`runtime.rules.ts:52–58,117–125,137–171`) only after parity. Keep adapters for `OMChatRuntime.hooks.ts`, `runtime-inventory.hooks.ts`, `app/shell/Shell.hooks.ts:123` and `pages/ai-agents/ai-agents.hooks.ts:31–74`.

**Suggested Jini home** — Check first, the confirmation surface and `@jini-ai/chat/react/chat-pane` selection helpers.

## 18. Keyed pacer and browser safety wrapper (design-first, held)

**Source** — `apps/server/src/composition/egress-lane.ts:1–181`, `index.ts:864` and `agent-plugin-backends.ts:1,51,672–725,1535–1577,1692–1699`. Browser `features/browser/src/{service.ts:12–269,actions.ts:9–219,rules.ts:6–175,tab-registry.ts:9–92,ports.ts:4–30,posting-account.ts:1–61,download-handoff.ts:25–55}` and `apps/server/src/composition/browser.ts:185–196,298`.

**Keep** — OM `createEgressLane(required: { clock: ClockPort; wait: PluginCapabilityDependencies['wait'] }): { run<T>(input: LaneCall<T>, options?: CallOptions): Promise<Outcome<T>>; runReport<T>(input: { key: string; attempt?: EgressAttempt; work(): Promise<Outcome<T>> }): Promise<Outcome<T>>; defer(input: { key: string; untilMs: number; attempt?: EgressAttempt }): void }`. Here `LaneCall<T> = { key: string; attempt?: EgressAttempt; effect: 'read' | 'write'; work(required: { markStarted(required: Record<string, never>): Outcome<void>; observeResponse(required: { response: Response }): void }): Promise<Outcome<T>> }` and `EgressAttempt = { reachedWire: boolean; refused: boolean; cooldownUntil?: number; throttled?: boolean }`. Browser `createBrowserService(required: BrowserServiceDeps): BrowserService`, `type BrowserService = ReturnType<typeof createBrowserService>`. Candidates include `classifyCommit(required: { action: BrowserAction; element?: BrowserElement; dialogMessage?: string }): CommitClass` and `untrusted(required: { origin: string; text: string }, optional: { maxLength?: number } = {}): UntrustedText`. `maskCards(required: { text: string }): { text: string; count: number }` is the shim at rules.ts:143–155. `CommitClass` is `'none' | 'commit' | 'pay'`.

Proposed `createKeyedPacer<K>(input: { now(): number; wait(input: { milliseconds: number; signal?: AbortSignal }): Promise<void>; minIntervalMs: number; maxKeys: number; maxWaiting: number }): { run<T>(input: { key: K; signal?: AbortSignal; respectCooldown: boolean; work(input: { markStarted(): void }): Promise<T> }): Promise<T>; defer(input: { key: K; untilMs: number }): void; dispose(): void }`. Map typed admission, cancellation and cooldown failures to OM outcomes. Separately propose `guardBrowserDriver(input: BrowserServiceDeps & { authorize(input: { context: CallContext; operation: BrowserTool; phase: 'review' | 'dispatch'; signal: AbortSignal }): Promise<void> }): Pick<BrowserService, 'tabs' | 'look' | 'act' | 'checkCommit' | 'commit' | 'handoff' | 'stopAll' | 'dispose'>` using structural ports from service:12–13.

**Stays in OM** — JSON key `[ownerId, workspaceId, pluginId, accountId ?? connectionId]`, 1 s spacing, 16 waiters, 1024 keys, cooldown blocking reads only, report slot, vendor feedback and `cooldownRefusal(required: { untilMs: number; now: number }): Extract<Outcome<never>, { ok: false }>`. Browser policy covers owner/service and cron rules, 500 site rules, tab sharing, credential capture, Stop persistence, owner-only resume, posting accounts, approvals, payment handoff, audit, Library and scoped single-use downloads.

**Edge cases** — FIFO, one active per key, cancellation immediately frees a queued slot. Check cooldown at admission, after spacing and at actual fetch. Stamp only accepted starts. Idle entries retain spacing/cooldown, next reservation sweeps after wait failure. 429 Retry-After ≤128 characters, future finite delta/GMT date within JS range. Monotonic defer, no retry. Separate report slot spans fetches and releases on throw. Never acquire the account barrier inside the lane (egress:1,24–71,75–115,124–179).

Stop attempts to persist the latch, aborts in-flight calls and stops backends with tabs or pending opens. Hide unsettled opens from agents, retain task/handoff across navigation, block agent writes during handoff and clear cross-origin masks/dialogs on tab sync. Refuse secret typing and value probes. Screenshot masks merge caller and known refs then cap at 64. Strip controls/bidi, mask Luhn-valid cards while keeping email/phone, default 16,384 characters. Check capabilities, submits, Enter, dialogs and actual labels. English verbs are a backstop. Hand payments to the user. Fail closed on intent audit, recheck posting account at click, confirm only sent receipts, audit outcome and never retry unknown (service:33–50,124–163,213–225, tab-registry:40–79, rules:10,51–82,101–175, actions:23,80–142,183–219).

**Tests** — `apps/server/tests/egress-lane.test.ts:33–147` includes “serializes same-key work and spaces starts; another key runs in parallel”, “slow preflight cannot compress actual fetch starts or stamp a refusal”, “rejects the seventeenth waiter and cancellation immediately frees admission”, and “keeps cooldown feedback local to a key and monotonic, while writes still run”. Lines 129–147 cover “honors Retry-After %s on a 429” and “ignores malformed Retry-After %s”. `apps/server/tests/agent-plugin-backends.test.ts:2376` covers “sets a key-local cooldown from a native HTTP 429 even when the plugin ignores it”. Under `features/browser/tests/`, `rules.test.ts:10` covers “classifies exact form submits even when their button has a neutral label”, `service.test.ts:91` “fails closed when the intent audit fails and never upgrades unknown receipts”, `posting-account.test.ts:23` “reads the OM browser account again before the click and refuses after a switch” and `stop-queue.test.ts:9` “stops every pending open before an effect and keeps future commands stopped”. Gaps — pacer clock jump and failure/cleanup combinations, and cross-backend cancellation/commit parity under the proposed policy ports.

**Delete after swap** — Held. Zero deletions and call-site changes. Future candidates are the pacer state machine under `createEgressLane` with the current composition binding retained, and reusable masking/classification/registry mechanisms inside the existing OM browser policy wrapper.

**Suggested Jini home** — Check first, keyed pacing under `@jini-ai/sidecar` or the shared scheduling layer, and the browser driver safety layer. Share #12’s counted redactor with `pii: 'cards'` (rules.ts:143–154). Keep browser-specific wrapping and masking order.

## 19. Plugin deadline signal

**Source** — 45 production `AbortSignal.any` sites under `content/agent-plugins/<plugin>/io.github.ainsep.openmarketing/`. The first 12 nest `AbortSignal.timeout` inline (11 files).

| Plugin | File and lines | Timeout (ms) |
| --- | --- | --- |
| apple-search-ads | `src/transport.ts:120–125` | 15000 |
| dropbox | `media-share.mjs:13–19` | 30000 |
| google-ads | `src/transport.ts:44` (`readSignal`, 42–45) | 30000 |
| google-workspace | `media-share.mjs:21–24` | 30000 |
| meta-ads | `src/read-capabilities.ts:101`, `src/instagram-fetch.ts:53`, `src/campaign-translation.ts:138,228`, `src/ad-image.ts:35` | 30000, min(input.timeoutMs, 15000), 30000, 60000, 60000 |
| microsoft-ads | `src/capi.ts:132`, `src/capabilities.ts:48` | 15000, 25000 |
| tiktok-ads | `src/transport.ts:12,57–60` | 15000 |

**Seven native two-step equivalents** — `amazon-ses/src/transport.ts:74–75` (10000), `google-ads/src/transport.ts:184–185` (min(input.timeoutMs, 15000)), `google-business-profile/src/main.ts:55` (input), `linkedin-ads/src/transport.ts:186–187`, `reddit-ads/src/transport.ts:183–184` and `snapchat-ads/src/transport.ts:110–111,177–178` (15000 each). One hybrid, `pinterest-ads/src/transport.ts:126–127`, requests 15000 from the injected factory and falls back to native 15000.

**25 other combinations** — Paths below omit `src/`. Preserve injection, optional absence and soft budgets.

| Plugin | File and lines |
| --- | --- |
| amazon-ads | `transport.ts:131–132` |
| amazon-ses | `mail.ts:283–284` |
| hubspot | `transport.ts:67–68` |
| kakao-ads | `transport.ts:90` |
| line-ads | `transport.ts:91–92` |
| microsoft-ads | `transport.ts:29–30,108–109,240–241,252–253` |
| naver-ads | `transport.ts:124–125`, `campaign-deployment.ts:148–149` |
| pinterest-ads | `transport.ts:80–81` |
| reddit-ads | `transport.ts:79–80` |
| resend-email | `transport.ts:68–69` |
| twilio-sms | `transport.ts:78–79`, `broadcast.ts:142–143,162–163` |
| vk-ads | `transport.ts:31–32` |
| whatsapp-business | `transport.ts:111–112`, `broadcast.ts:116–117,135–136` |
| x-ads | `transport.ts:173–174,404–405` |
| yandex-direct | `transport.ts:157–158`, `campaign-deployment.ts:169–170` |

Outside plugin counts, native equivalents are `apps/agent/src/composition/serve.ts:58` (5000) and under `apps/server/src/composition/`, `browser.ts:122–123` (10000), `catalog-media-files.ts:32–33` (4000) and #16’s `addon-federation.ts:135,363–364,430` (15000). Line 372 combines an existing budget with exchange cancellation. Line 383 checks the timer separately. Line 226 is a standalone cooldown.

Other host combinations keep their timer lifecycle. Under `apps/`, see `agent/src/{runtime/model.ts:300–303,om-client/index.ts:103–108,150–151,178–179}`, `server/src/{integration-oauth-vendors.ts:193–194,inbound/model.ts:154–156,cli/index.ts:165–170,273–275,327–328,cli/http.ts:233–238,cli/addons.ts:51–54,86–87,composition/cli.ts:70,composition/reporting.ts:79–83,composition/agent-plugin-backends.ts:471–491}` and `studio/src/features/chat-run/model/session.ts:510–512,525–527,613–619,645–647`.

**Keep** — Google Ads `readSignal({ signal }: { signal?: AbortSignal }): AbortSignal` is the current 30 s wrapper.

Proposed `deadlineSignal(input: { timeoutMs: number; signal?: AbortSignal }): AbortSignal` for all 19 native plugin sites and compatible native host uses above. Export for TS and MJS.

**Stays in OM** — Duration, clamp, start point, fetch/body scope and error/reconciliation policy. Keep the 26 hybrid/injected sites local, including optional Naver/Yandex deadlines, Kakao’s possible `any([])` and separate Microsoft/X soft budgets. Preserve disposable timers and polling waits.

**Edge cases** — Create one timeout at the current point. Propose returning it directly without a caller (inline sites currently wrap even one signal). Otherwise use native `any` and preserve the first reason including pre-aborted callers. Google Ads and Business Profile two-step sites put the caller first. Preserve ordering for already-aborted injected pairs. Google reads share 30 s across windows (transport:42). TikTok includes credentials (57) but canonical reads take the caller signal unchanged (142–148). Apple includes streamed body reads without retry (120–125,148).

**Tests** — `tiktok-ads/.../tests/transport.test.ts:36,165,320` “cancels during credential lookup without sending”, “sets the call-time Access-Token header on a fixed GET and propagates a deadline” and “passes the caller signal unchanged to canonical read transport without an ambient timeout”. `google-ads/.../tests/read-capabilities.test.ts:398` “Google cancellation between windows stops all later fetches”. Apple `tests/adapter.test.ts:51` “cancels a pending response body read on caller abort” and `tests/adapter.tdd-1201.test.ts:137` “classifies the Apple network deadline as unavailable”. `microsoft-ads/.../tests/read.test.ts:51,58` “uses the injected 15-second RPC timeout without retrying” and “expires an in-flight RPC when the injected total deadline fires”. Gap — shared helper contract for already-aborted priority and timeout reason with or without caller signal.

**Delete after swap** — Replace 12 inline and seven native two-step compositions. Remove Google Ads `readSignal` and update `src/transport.ts:27` and `src/read-capabilities.ts:8,120` with the same 30 s policy. Keep every plugin file. Do not replace #16’s separate timer check with a combined abort flag.

**Suggested Jini home** — Check first, `@jini-ai/core` abort/deadline primitive.

## Extraction size

Estimates count gross implementation lines retired or replaced, including whole files and removed barrel lines. Exclude tests, generated assets and new adapters. `~` marks partial estimates. #19 counts the replaced lines at 19 sites plus the Google wrapper and caller edits.

| Item | Size | Jini home | OM lines deleted |
| --- | --- | --- | ---: |
| 1. Window centering | S | desktop-host/electron/usability | 18 |
| 2. CLI workspace and images | M | agent-runtime | 34 |
| 3. Chart palette | S | charts-echarts/charts-recharts | 3 |
| 4. SQLite trace loader | M | diagnostics | ~58 |
| 5. Server supervisor | L | sidecar | ~175 |
| 6. Rotating log | S | diagnostics log sink | 54 |
| 7. Process sampler | M | sidecar CPU sampler | ~75 |
| 8. Calendar store port | S | agent-plugins/calendar, check first | ~16 |
| 9. Report CSV | S | file-processor/csv, check first | 30 |
| 10. Transaction facade | L | sqlite or db/kernel, check first | ~155 |
| 11. Spreadsheet engine | L | documents/spreadsheets, check first | 0 |
| 12. Chat redaction | M | core redaction | 123 |
| 13. Credential sealer | M | platform/secrets, check first | 109 |
| 14. E2E harness core | L | testing | ~350 |
| 15. Image size | S | media or file-processor, check first | 54 |
| 16. Federation deltas | L | mcp/federation, check first | 0 conditional |
| 17. Approval and picker deltas | M | confirmation surface and chat/react/chat-pane, check first | 0 conditional |
| 18. Pacer and browser wrapper | L | sidecar and browser safety, check first | 0 held |
| 19. Deadline signal | S | core, check first | ~29 (19 sites) |

## Astra review (12-18)

1. Corrected overlap and shrink coverage. Proposed one helper for initial and recovery centering.
2. Specified stable paths, decoded limits and one batch across retries and document-only turns.
3. Separated fallback palettes from Studio overrides and corrected auto-mode precedence.
4. Corrected loader types, alias checks and partial lease cleanup.
5. Corrected the five-variable environment, readiness limits and Windows probing.
6. Documented mixed byte and character accounting and first-write rotation failure.
7. Separated per-PID warnings and group totals from host probes and caching.
8. Flagged the stale Calendar comment and scoped the swap to binding and caching.
9. Specified formula handling and one CSV encoder shared with #11.
10. Separated FIFO ownership from transaction handling and corrected release-failure coverage.
11. Confirmed the engine is absent on main. Marked evaluation and save ports as proposals.
12. Specified scan thresholds, shielding, the translation script import and shared redaction with #18.
13. Recorded the exact envelope and derivation inputs and added server test consumers.
14. Separated JavaScript exports from proposed APIs and corrected budgets, locks and evidence order.
15. Added header minima, WebP layouts and the saved-image read cap.
16. Separated live dispatch from the standalone host and corrected transport limits and conditional removals.
17. Kept polling and writes in OM and added picker consumers and save-order tests.
18. Kept both designs on hold and clarified pacing, masking and commit checks.
19. Listed all 45 plugin sites, separated 19 native swaps and identified host equivalents.
