# Jini extraction specs (12-18)

OM `origin/main` at `c011c1a44d53e8e3ce39d6491973d426633b69be`. Ranges are inclusive on that commit. Signatures describe current OM unless marked proposed. The OM convention is `fn(required, optional?)`, with required dependencies in the first object and optional settings in the second. Foreign callbacks retain their ABI.

## 1. Center a window in a work area

**Source** — `apps/desktop/src/electron-host.ts:51–80,143–167` and `apps/desktop/src/main.ts:239–245`. The named functions are still present. `window-bounds.ts` handles saved geometry.

**Keep** — Proposed `centerInWorkArea(required: { workArea: Rectangle; size: Pick<Rectangle, "width" | "height"> }): Rectangle`. OM has `centeredWindowBounds(required: { workArea: Rectangle; bounds: Pick<Rectangle, "width" | "height"> }): Rectangle` and `initialWindowBounds(required: { workArea: Rectangle }): Rectangle`. Rectangle is structurally `{ x: number; y: number; width: number; height: number }`.

**Stays in OM** — 1360×900 default and the primary display fallback in `main.ts`. Saved-window selection and display selection stay with the host. The pure function takes geometry. The recovery caller supplies the current window bounds and the cursor display's work area.

**Edge cases** — Clamp both axes independently, preserve the work-area origin including negative coordinates, and floor each half-gap. Keep windows with at least 1 DIP of overlap. Re-read the layout after show because constructor placement can be stale. Native recovery errors pass through the existing open failure boundary. See `electron-host.ts:51–73`.

**Tests** — `apps/desktop/tests/electron-host.test.ts:259–269,313–339` has “centers and caps initial geometry inside the primary work area %j”, “preserves a visible window on the negative-x external display”, “uses the display layout at show time after a display changes during load”, “centers restored dimensions without growing them”, and “maps a native recovery failure to the existing safe open error and destroys the window”. Gap: odd-axis remainder and a shrunk restored window on the cursor display.

**Delete after swap** — Remove both geometry exports from `electron-host.ts:51–68`. In `main.ts:16,240` import Jini and pass the OM default explicitly. In `electron-host.ts:79` use `size: bounds`. Retarget the direct geometry tests and retain recovery assertions in OM.

**Suggested Jini home** — `@jini-ai/desktop-host/electron/usability`.

## 2. CLI workspace and image staging

**Source** — `apps/agent/src/runtime/cli-attachments.ts:1–34`, `apps/agent/src/runtime/cli.ts:17–36,264–312`, `apps/server/src/runs.ts:245–306`, `packages/contracts/src/api/index.ts:66–72,255–259`.

**Keep** — `type AttachmentFiles = Pick<typeof import('node:fs/promises'), 'mkdir' | 'mkdtemp' | 'writeFile' | 'rm'>`. Current `prepareCliWorkspace(required: { fs: AttachmentFiles; root: string; run: StartRunRequest }): Promise<string>` and `stageCliImages(required: { fs: AttachmentFiles; root: string; run: StartRunRequest; images: NonNullable<AssistantContext['images']> }): Promise<{ paths: string[]; root: string; close: () => Promise<void> }>`. Proposed required fields at the Jini boundary replace `run` with an opaque `workspaceKey: string` or `batchKey: string`, respectively, and pass `images: readonly { mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; bytes: Uint8Array }[]` plus `limits: { maxCount: number; maxImageBytes: number; maxTotalBytes: number }`.

**Stays in OM** — Owner/workspace authorization, grant resolution, MIME sniffing, transport encoding, model-specific admission, and ownership of the private agent root. OM supplies the bytes and stable identity derived from `[scope, conversationId]` or `[scope, runId]`. Preserve the existing workspace namespace/key derivation or map it explicitly for CLI resume.

**Edge cases** — Claude keys sessions by cwd, including turns without images (line 7). Stable workspace is recursively created with mode 0700. Staging uses a private random `mkdtemp` directory, index and MIME-derived names, exclusive 0400 files, reads only resolved bytes, and recursively removes the entire directory after partial writes or on caller disposal (lines 15–33). The helper assumes upstream bounds. OM enforces four images and 25 MiB per image, at most 100 MiB for four at that bound, plus stricter model limits. Count actual bytes at a standalone staging boundary. Preserve cleanup on prelaunch failure, normal settlement and Stop. Document-only turns also use the staging directory and its close callback (cli.ts:292–311).

**Tests** — `apps/agent/tests/cli-runtime.test.ts:414–485` has “codex receives scoped images and removes them after the run”, “claude receives scoped images and removes them after the run”, “cleans a partially written image batch and never uses caller paths as filenames”, and “removes staged images when bridge setup fails before any CLI launch”. `apps/agent/tests/cli-resume.test.ts:187` has “uses an explicit concrete Claude model and the same cwd with or without attachments”. `apps/server/tests/owner-api.test.ts:779–806` “checks canonical attachment totals and rejects image batches that exceed the model broker before launch” asserts both count and model byte refusals. Gaps: standalone byte/count checks, directory permissions, cleanup failure precedence, and cross-scope cwd stability.

**Delete after swap** — Remove `cli-attachments.ts` and its three exports. Retarget `cli.ts:17,20,36,267,299` and the direct partial-failure test import. Keep the upstream schemas and grant resolver.

**Suggested Jini home** — `@jini-ai/agent-runtime`, Node CLI workspace and attachment staging.

## 3. Chart defaults across color-vision modes

**Source** — `content/plugins/charts-echarts/src/options.ts:6–51,54–79,95–97,180–183,211–219`, `src/provider.ts:58–65,88–116` in the same package, generated `0.1.0/client/provider.js:39` and `0.1.0/jini.plugin.json:32–37`, and `handoffs/charts-echarts-default/README.md:1–10` with light/dark images. `21028ed5f` changed ECharts defaults, its generated artifact and the handoff. OM's Recharts distribution is `content/plugins/charts-recharts/0.1.0/client/provider.js:63` (shared token consumption) and `jini.plugin.json:1–36` in that distribution.

**Keep** — Existing `chartOption(input: OptionsInput): EChartsOption`. `type OptionsInput = { spec: Spec; theme: ChartRenderInput['theme']; element: HTMLElement; initial: boolean; lineY: (input: { value: number }) => number }`, with `type Spec = Pick<ChartSpec, 'kind' | 'categoryKey' | 'title' | 'axes' | 'format'> & { data: Record<string, unknown>[]; series: { key: string; label?: string; color?: string }[] }`. The transferable data is six ordered defaults per mode. Light `#007A52 #284971 #A28B15 #9132AF #74351B #3394C1`. Dark `#35D29C #909AEA #E2AA1D #EABEF4 #EA643D #328F8F`. Proposed shared `chartPalette(required: { mode: 'light' | 'dark' }): readonly string[]`. Canvas color resolution remains renderer-local.

**Stays in OM** — App theme tokens, accent, and packaging/activation policy. Use host-provided `ChartRenderInput['theme']` tokens and the mount element. OM supplies its CSS aliases through the theme boundary.

**Edge cases** — Source comment at lines 6–7 requires hue/lightness separation under protanopia, deuteranopia and tritanopia, accent first, and ≥3:1 contrast on the corresponding base surface. Explicit mode wins, then nearest valid `data-color-scheme` in auto, then OS preference with light fallback. Token priority is `--jini-chart-N`, `--jini-chart-default-N`, then the slot-1 OM accent if present, then the literal. Color resolution uses the element's owning document for canvas (line 25). Explicit series colors override defaults, cartesian defaults cycle, donut overrides the first swatch, and heatmap ranges from surface to accent.

**Tests** — `content/plugins/charts-echarts/tests/provider.test.ts:90–103` “updates kind, labels, format and theme; replaces old tokens”. `tests/artifact-provenance.test.ts:8` “ships a bundle built from the pinned Jini release, not an older schema”. The handoff has visual captures. Gaps: automated contrast, pairwise separation under each simulation, token-precedence and auto-mode assertions, and Recharts parity. The commit added no automated tests.

**Delete after swap** — Remove OM's `lightPalette` and `darkPalette` literals and replace `appearance`'s default lookup in `options.ts:8–9,37`. When OM can source both renderers from registry artifacts, retire their vendored copies in the packaging change. The three lines counted below cover the palette swap only.

**Suggested Jini home** — `@jini-ai/charts-echarts` and `@jini-ai/charts-recharts`, shared palette contract. Check first for shared theme code.

## 4. SQLite trace loader

**Source** — `apps/server/src/composition/sqlite-trace.ts:24–195`, `apps/server/src/composition/index.ts:19,160,401–404,643–645`, `apps/server/src/composition/assistant-trace.ts:12–104` (OM trace bridge), `apps/server/src/composition/serve.ts:36–46` (computed module loader).

**Keep** — Current `bindSqliteTrace(required: { config?: TraceInput; openSqlite: OpenSqlite; loadModule?: LoadModule; appDb: string; projectRoot: string; clock: ClockPort; env: Readonly<Record<string, string | undefined>>; ownerToken: string; sessionTokens: readonly string[] }): Promise<SqliteTrace | undefined>`. `type TraceInput = { path: string; scenario: string; commit: string | undefined }`; `interface SqliteTrace { tracker: Tracker; assistant: AssistantTraceHost; dispose(): Promise<void> }`. `type OpenSqlite = (required: { path: string }) => Database.Database`; `type LoadModule = (required: { moduleUrl: string }) => Promise<Record<string, unknown>>`. Proposed `loadSqliteTraceProviders(required: { input: { path: string; app: string; scenario: string; commit: string }; open: ReturnType<typeof traceOpener>; loadModule: LoadModule; exactSecrets: readonly string[]; onFailure: (input: { error: unknown }) => void }): Promise<{ sink: AiTraceSink; observability: ObservabilityPort; version: string; dispose(): Promise<void> }>`. The `open` port exposes `exec({sql}): void`, `run({sql, params?}): number`, `query({sql, params?}): Record<string, unknown>[]`, `transaction<T>({work}: {work: () => T | Promise<T>}): Promise<T>` and `close(): void`; params are readonly SQLite scalar/binary bindings.

**Stays in OM** — `traceConfiguration`, explicit dev/test opt-in, OM app/scenario/commit metadata, git fallback, secret collection and the assistant-event bridge and reporter. Inject metadata, exact secrets, failure logging, module import and a dedicated SQLite opener. OM checks that the trace path cannot alias the app DB at configuration and at open.

**Edge cases** — Disabled tracing skips loading. Alias checks use canonical paths, canonical parents for missing files, and device/inode for hard links (line 53). The manifest restricts plugin/provider contracts and the code verifies its entry digest before import. Capture only providers (line 130). Both leases must exist and get disposed even on partial setup failure. The provider owns the connection; explicit `BEGIN IMMEDIATE` supports async migration and rollback reports both failures (lines 77–100). Callers supply known boot secrets (line 42).

**Tests** — `apps/server/tests/sqlite-trace.test.ts:121–166` “records the assistant run, model turns, tool call and returned incident in the SQLite timeline”, “refuses the application database as a trace destination before opening SQLite”, and “ignores the trace destination in production”. Gaps: direct malformed manifest/digest, partial lease cleanup, and combined migration and rollback failure assertions.

**Delete after swap** — Remove `sqliteTraceContributions`, `hasMethods`, the plugin manifest/capture constants and schemas, and the provider-host setup/init/disposal block from `sqlite-trace.ts`. In `bindSqliteTrace`, use the Jini loader result for reporter, tracker, and assistant construction. Keep the file and its two exports for the OM adapter. `index.ts` continues to call that adapter.

**Suggested Jini home** — `@jini-ai/diagnostics`, SQLite trace provider loader. Check first against the existing `@jini-ai/provider-plugins/observability-sqlite-trace` integration.

## 5. Desktop server supervisor

**Source** — `apps/desktop/src/om-server.ts:1–234` (Tovu attribution at 1–4), `ports.ts:11–32`, `process-group.ts:1–29`, `composition/index.ts:5,150`, `main.ts:221–232` under the same app, and `apps/server/src/composition/serve.ts:175–177`.

**Keep** — `createServerSupervisor(required: ServerEffects & { nodeExecutable: string; serverEntry: string; stateRoot: string }, options?: { bootTimeoutMs?: number; stopGraceMs?: number }): ChildSupervisorPort`. `ServerEffects` has `platform: NodeJS.Platform`, `spawn(required: { nodeExecutable: string; serverEntry: string; env: Record<string, string> }): Child`, `signalGroup(required: { pid: number; signal: NodeJS.Signals | 0 }): void`, `schedule(required: { callback: () => void; delayMs: number }): () => void`, `now(required: Record<string, never>): number`. `ChildSupervisorPort` has `start(required: { child: "server" }): Promise<Outcome<ServerReady>>` and `stop(required: { child: "server" }): Promise<Outcome<void>>`. `ServerReady` has `studioUrl: string; channel?: ServerChannel; onExit(required: { listener: (outcome: Outcome<void>) => void }): () => void`; channel has `send(required: { message: object }): void` and `onMessage(required: { listener: (input: { message: unknown }) => void }): () => void`. In Jini parameterize readiness payload and failure mapping. Keep `createSignalGroup(required: ProcessGroupEffects): ServerEffects["signalGroup"]` if the sidecar lacks platform tree signaling.

**Stays in OM** — Spawn command/entry, sandbox env, dev loader and environment overlays in main, readiness line recognition and strict `studioUrl` schema, safe OM errors, local desktop lifecycle and IPC payload meanings. Inject spawn, tree signal/probe, monotonic clock, cancellable scheduler and `parseReadyLine(required: { line: string }): Outcome<string> | undefined` via the OM adapter. Main currently adds host login env and dev/trace overrides to the five explicit `OM_*` fields in `startNow`.

**Edge cases** — Bounded 4096-character stdout framing, split lines, stdout-only readiness, silent stderr drain, replay of terminal events and boot timeout (lines 37–54). Idempotent shared start/stop, stop wins during boot, no automatic restart. Probe only the owned detached group and treat only ESRCH as absent. Require both reaping and group disappearance after TERM/grace and KILL, because parent exit leaves descendants (lines 150–197). Windows uses owned tree termination. IPC is optional and sends after disconnect are dropped (line 136).

**Tests** — `apps/desktop/tests/om-server.test.ts:81–264` includes “shares startup, exposes readiness, reaps on repeated stop, and replays exit”, “uses only explicit sandbox env and spawns once for split readiness”, “bounds a newline-free stdout buffer”, “times out boot and reaps without leaking stderr diagnostics”, “stop during boot wins over a subsequent readiness line”, “parent exit does not skip SIGKILL of a surviving descendant group”, and “group signal failure is reported rather than claiming cleanup succeeded”. `process-group.test.ts:5–38` also covers “signals the negative pid so the whole detached group receives it” and “probes with signal 0 on the pid itself and never runs taskkill”. Gaps: IPC delivery, unsubscribe and disconnect, and live Windows tree cleanup.

**Delete after swap** — Keep `om-server.ts` as the readiness and spawn adapter. Remove `watchChild`, `childChannel`, `signalOwned`, `waitGone`, `stopOwned` and the local supervisor state machine. Replace the implementation behind `createServerSupervisor` used by `composition/index.ts:150`. If sidecar exposes tree signaling, remove `process-group.ts` and retarget `main.ts:225`; retain OM protocol tests.

**Suggested Jini home** — `@jini-ai/sidecar`, supervisor and owned process tree. Check first for the Tovu-derived host implementation.

## 6. Desktop rotating log

**Source** — `apps/desktop/src/desktop-log.ts:1–54`, `apps/desktop/src/main.ts:22,42–55`.

**Keep** — `createDesktopLog(required: { files: LogFiles; directory: string; now: () => Date }, optional?: { maxBytes?: number; keep?: number }): DesktopLog`. `LogFiles` has `makeDirectory(required: { path: string }): void`, `append(required: { path: string; text: string }): void`, `size(required: { path: string }): number`, `rename(required: { from: string; to: string }): void`, and `remove(required: { path: string }): void`. `DesktopLog` has `readonly path: string` and `info(required: { message: string }): void`, `error(required: { message: string }): void`.

**Stays in OM** — Electron log directory, open-log-folder action, calls at boot/failure sites and filesystem adapter with 0700 directory and 0600 file creation. Supply those effects and clock to the diagnostic sink. Preserve the `app.log` name through sink configuration.

**Edge cases** — Local only (lines 1–3). Lazy directory creation, bounded rollover across three numbered files by default, rotation before a write would exceed 1,000,000, missing intermediate archives tolerated, writes best effort (lines 22–36,46–50), timestamp/level and indented multiline entries. The comparison currently uses JS string length plus existing byte size. Decide byte accounting and behavior for a single oversized entry explicitly.

**Tests** — `apps/desktop/tests/desktop-log.test.ts:18–41` “creates the logs directory once and writes timestamped lines to app.log”, “rotates past the size limit, keeps a bounded number of files and drops the oldest”, “never throws when the disk fails”. Gaps: multibyte rollover, equality at the threshold, single oversize entry, and partial rotation/next-write recovery.

**Delete after swap** — Delete `desktop-log.ts` and its three exports. Replace `main.ts:22,43–53` and transfer rotation tests. Keep Electron-specific action and logging call sites.

**Suggested Jini home** — `@jini-ai/diagnostics`, log sink. Check first.

## 7. Process grouping and warnings

**Source** — `apps/server/src/diagnostics-memory.ts:1–139` is the live grouping and warning code. `apps/server/src/composition/index.ts:87,432–435` supplies roots and probes. `packages/contracts/src/diagnostics/index.ts:6–27` is the OM wire shape.

**Keep** — `createMemoryMonitor(required: { ports: MemoryPorts }): { get(required: { panelOpen: boolean }): Promise<MemorySnapshot> }`. `type MemoryPorts = { appPid: number | null; serverPid: number; agentPid(): number | null; platform: NodeJS.Platform; listUsage(): Promise<readonly ProcessUsage[]>; samplePrivateMemory?: PrivateMemorySampler; now(): number }`. `pollInterval(required: { panelOpen: boolean; platform: NodeJS.Platform }): number` is app cadence. Lift process CPU sampling and warning logic with ordered named roots, probe exclusion and thresholds supplied by the host. Existing constants are `memoryWarnBytes = 1_500_000_000` and `cpuWarnPercent = 80`.

**Stays in OM** — Root discovery and App/Server/Agent labels, Open/closed UI cadence (5 s, Windows 10 s, collapsed 60 s), thresholds, and unavailable wire response. Inject root PIDs, list/classification effects, clock, exclusion predicate and warning policy. Continue using Jini's existing private-memory reader/classifier and expose a distinct sampler option for the current 60 s cache.

**Edge cases** — One usage-list sample per read, with optional cached private-memory measurements. CPU is a rounded, nonnegative cumulative delta as percent of one core; first or non-increasing-time samples are null. Two consecutive ≥80 samples trigger a warning and disappearing PIDs clear history. Subtract nested roots to avoid double counting, exclude sampler processes, omit empty groups, preserve mixed memory metrics, sum known CPU only, and warn at ≥1.5 GB per group. Failure yields unavailable with nullable totals. See lines 28,49,66,84 and 102–138.

**Tests** — `apps/server/tests/diagnostics-memory.test.ts:22–78` “groups only OM processes into App, Server and Agent, leaves other apps and the sampling probe out”, “reports CPU as unavailable (null, never 0) until a second sample exists”, “warns at 1.5 GB per group, inclusive, and not below”, “warns on CPU only after two consecutive samples at or above 80 percent”, “omits the Agent group while no agent runs, and says unavailable when the process list cannot be read”, and “in web mode (no desktop app) the App group is absent and the server tree is the whole total”. Gaps: PID reuse, overlapping asynchronous reads, clock regression, sampler cache expiry and mixed metrics.

**Delete after swap** — In `diagnostics-memory.ts` remove `Seen`, `Reading`, `cachePrivateMemory`, `withCpu`, `cpuSince`, `groupReadings`, `buildGroup`, `subtotal` and `metricOf` once provided by the sampler. Retain the monitor adapter, polling/wire mapping and OM totals. Update its internal invocation, keeping composition on the OM adapter.

**Suggested Jini home** — `@jini-ai/sidecar`, CPU sampler. Check first against `@jini-ai/desktop-host/electron/memory-sampler`.

## 8. Calendar SQLite host store

**Source** — `apps/server/src/composition/calendar.ts:9–26,35–113`, `calendar-package.ts:7–48`, `serve.ts:25–34,179`, `index.ts:149–152,446–447,995–1010`, and `content/agent-plugins/calendar/package-source.json:1`. The SQLite store implementation is supplied by the registry package's `lib/sqlite-store.mjs`. OM has a loader and binding.

**Keep** — `type CalendarSqlite = Pick<Database.Database, 'exec' | 'prepare'>`. `type CalendarPlugin = { manifest: unknown; modules: Readonly<Record<string, CalendarToolModule>>; createSqliteCalendarStore(required: { db: CalendarSqlite; workspaceId: string }): unknown }`. `type CalendarToolModule = { withWorkspace(required: { store: unknown; timeZone: string }): CalendarInvocation }`, `type CalendarInvocation = { invoke(required: { input: unknown; signal?: AbortSignal }): Promise<unknown> }`. Proposed host port `withWorkspaceStore<T>(required: { workspaceId: string; work: (input: { store: unknown }) => Promise<T> }): Promise<T>`. The port owns store acquisition and runs work within the host's exclusive lease.

**Stays in OM** — Authenticated owner/workspace keying, native handle and `UnitOfWork`, trust verdict/add-on activation, `om_` tool names, input bounds, error mapping, read-before-delete review, and owner-only page integration. Supply scoped storage/transaction and time zone through the ports.

**Edge cases** — Synchronous statements and first-use table creation need the same exclusive FIFO lease and open transaction (calendar.ts:65–72). The 64-store map refreshes recency. Plugin validates individual fields, while OM enforces a 16 KiB envelope (lines 35–37). A declared missing or malformed package fails boot, undeclared installs are skipped, and the trust verdict gates tools and page (calendar-package.ts:19–26).

**Tests** — `apps/server/tests/calendar.test.ts:65–130,217–235` includes “binds one store per owner and workspace, reuses it, and runs every store call inside the open transaction”, “reviews a delete with the stored event title before the destructive call”, “rejects oversized or non-object input before reaching the plugin”, “loads nothing unless Open Marketing bundles the Calendar”, and “fails boot for a declared package with a malformed tool module”. Gaps: LRU eviction, real SQLite isolation/lazy schema rollback, and concurrent owners.

**Delete after swap** — With a supported plugin storage entrypoint, remove `storeSchema` and the direct `lib/sqlite-store.mjs` load from `calendar-package.ts:13,42`; use the new factory in its returned plugin binding at line 45. Keep the OM transaction/cache and `bindCalendarTools` behind the port. There is no OM store implementation to delete.

**Suggested Jini home** — Check first, `@jini-ai/agent-plugins/calendar` storage port and existing SQLite adapter.

## 9. Report CSV

**Source** — `apps/server/src/composition/report-csv.ts:1–30` and `saved-reports.ts:9,136–149` under the same directory.

**Keep** — `type CsvColumn = { key: string; label: string }`; `type Cell = unknown`; `type Row = Readonly<Record<string, Cell>>`; `csvCell(required: { value: Cell }): string`; `reportCsv(required: { columns: readonly CsvColumn[]; rows: readonly Row[] }): string`.

**Stays in OM** — Report lookup, scope policy, key and label selection from the saved chart, filename, HTTP/tool handling and persistence. Supply already-ordered columns and rows to the pure writer.

**Edge cases** — Formula prefixes `= + - @ TAB CR` are neutralized even through quoting or leading whitespace (lines 7–12). Finite negative numeric cells stay numbers. Null/undefined/non-finite numbers emit empty cells, booleans stringify, and JSON-compatible structured values serialize before escaping. Double quotes are doubled and fields with comma/quote/CR/LF are quoted. Headers use the same sanitizer. CRLF separates lines and terminates output (lines 23–25). `unknown` admits values that JSON.stringify can reject or return undefined for. Document this or obtain a defined outcome at the new boundary.

**Tests** — `apps/server/tests/reports-audience.test.ts:36–55` “neutralizes spreadsheet formulas, quotes separators, and keeps numbers numeric” and “pins a chat chart, lists it, exports CSV, and refuses a stale edit” cover formula/quotes and export output. Gaps: hostile headers, embedded CRLF, missing fields, booleans/non-finite values and unsupported serialization.

**Delete after swap** — Delete `report-csv.ts` and its three exports. Change `saved-reports.ts:9,146` and the direct test import in `reports-audience.test.ts:8`. Keep OM saved reports.

**Suggested Jini home** — Check first, `@jini-ai/file-processor/csv`.

## 10. OM database transaction facade

**Source** — `packages/om-db/src/transaction.ts:1–196`, `ports.ts:3–49`, `sqlite.ts:1–188`, `index.ts:1–4` under the same package, `packages/contracts/src/index.ts:35–49`, and `apps/server/src/composition/database.ts:7–26`.

**Keep** — `withTransaction<T>(required: { pool: PgPool; work: (tx: PgQueryable & SqlSession) => Promise<T> }, optional?: TransactionOptions): Promise<T>`; `interface TransactionOptions { statementTimeoutMs?: number; lockTimeoutMs?: number; observer?: PgObserver }`. `PgObserver = (event: PgEvent) => void`; `PgEvent` fields are `operation: 'connect' | 'query' | 'release' | 'transaction'; status: 'started' | 'succeeded' | 'failed'; errorClass?: string`. `PgPool` has `kernel?: KyselyKernel<unknown>; connect(): Promise<PgClient>`; `PgClient extends PgQueryable` has `release(required: { destroy?: boolean }): void`; `PgQueryable.query<Row extends Record<string, unknown> = Record<string, unknown>>(required: { text: string; values?: unknown[]; script?: true }): Promise<QueryResult<Row>>`. Proposed facade transfers lease lifecycle, rollback-on-denial via an injected result predicate, nested session joining and observation. Keep driver/result/session translation at the host boundary.

**Stays in OM** — `PgFoundationError` and code mapping, canonical `SqlSession`/`UnitOfWork`, trusted migration script admission and DB setup/ownership. Supply the existing shared `KyselyKernel`, queryable lease, observer, failure mapping and structural `ok === false` decision via a port. The checked driver bridge stays outside this item.

**Edge cases** — SQLite overrides are rejected before lease acquisition (lines 4–7,44–53). Successful results commit, throws roll back and failed Outcomes return only after verified rollback. Nested calls join the root. Retained sessions reject both queries and nested transactions. Uncertain commits quarantine the handle and never retry the body, while combined failures retain both causes (lines 83–96,132–140,165–190). Observer errors have no effect and events contain allowlisted error classes only (lines 13–43,190–196).

**Tests** — `packages/om-db/tests/bridge.test.ts:56–130,216–390` includes “commits success and rolls back the original returned Outcome”, “joins the same session; the outer caller can handle a nested denial or throw”, “rejects overlap and both retained session entry points”, “rejects timeout overrides before acquiring a lease”, “preserves committed rows and quarantines an uncertain COMMIT without retry”, “retains COMMIT failure when the kernel rollback also fails”, “queues concurrent roots FIFO on one handle, commits each alone, and fails a nested root fast”, and “reports only an allowlisted underlying error class”. `sqlite-fixture.test.ts:27` “joins OM and Jini writes, rolls back denials, and expires both session entry points”. Gaps: failed-Outcome rollback plus release failure and explicit cross-implementation conformance for error precedence.

**Delete after swap** — Remove `observed`, `emit`, the lifetime guard/session wrapper, the lease orchestrator, `OutcomeRollback`, `kernelTransaction`, `kernelBody`, and `releaseClient` when the shared facade owns those operations. Keep `withTransaction` and `TransactionOptions` in `transaction.ts` as the OM compatibility boundary. Retarget their internal implementation for `sqlite.ts:158` and `database.ts:21`. Keep any OM validation and error-class projection there.

**Suggested Jini home** — Check first, `@jini-ai/sqlite` or `@jini-ai/db/kernel` (OM already injects its SQLite kernel).

## 11. Spreadsheet engine and persistence ports

**Source** — `content/agent-plugins/spreadsheets/` and `apps/server/src/composition/spreadsheets.ts` are absent on main. Searches for Arquero and spreadsheet operation/binding names found no relocated engine in tracked OM source. The existing adjacent interfaces are `apps/server/src/composition/saved-reports.ts:15–36,151–167` and `features/media-library/src/types.ts:47–63`.

**Keep** — No current OM Arquero exports or exact operation signatures to carry over. Shape, derive and aggregate are the requested Jini engine surface. The live saved-report adapter is `bindSavedReports(deps: SavedReportsDeps): SavedReports` with `type SavedReports = ReturnType<typeof bindSavedReports>`. Its save entry takes `input: { context: CallContext; value: z.infer<typeof savedReportSchemas.saveInput>; operationId?: string }` and returns `Promise<Outcome<SavedReport>>`.

**Stays in OM** — Library save target, scoped saved-report persistence, reporting refresh sourcing and revision policy. Proposed plugin seams `saveDocument(required: { name: string; bytes: Uint8Array; mediaType: string; operationId?: string }, optional?: { signal?: AbortSignal }): Promise<{ id: string }>` and `saveReport(required: { name: string; spec: ChartSpec; operationId?: string }, optional?: { signal?: AbortSignal }): Promise<{ reportId: string; revision: number }>`. The host binds scope and maps typed persistence refusals at this seam.

**Edge cases** — No tracked engine semantics to confirm. The existing saved-report store bounds the input and validates again with Jini's chart schema, allows only supported refresh columns and scopes operations by workspace and revision (saved-reports lines 15,49,151). A future engine contract needs fixture-defined shape, derive and aggregate semantics before those operations can be specified exactly.

**Tests** — No spreadsheet engine tests found. `apps/server/tests/reports-audience.test.ts:46–84` “pins a chat chart, lists it, exports CSV, and refuses a stale edit”, “rejects a spec Jini cannot draw and a refreshable report with non-refreshable series”, and “refreshes a sourced report from saved campaign results over a rolling window” cover only the report port. Gaps: all engine behavior and both plugin port integrations.

**Delete after swap** — Zero verified OM deletions or spreadsheet call-site changes on main. Hook up the future Jini plugin through the two OM host ports.

**Suggested Jini home** — Check first, Jini documents/spreadsheets agent plugin.

## 12. Browser-build chat secret shape

**Source** — `packages/contracts/src/values/chat-secret-shape.ts:1–121` and `packages/contracts/src/index.ts:65–66`.

**Keep** — `type ChatTextRedaction = { readonly text: string; readonly secretRedacted: boolean; readonly count: number }`; `type ChatTextRedactor = (required: { readonly text: string }, optional?: { readonly secretField?: boolean; readonly safeIds?: readonly (string | RegExp)[] }) => ChatTextRedaction`. `mayHoldToken(required: { text: string }): boolean`, `holdsOpaqueToken(required: { text: string }): boolean`, `oneWordLineRuns(required: { text: string }): readonly (readonly string[])[]`, `wrappedWordRuns(required: { text: string }): readonly (readonly string[])[]`, and `redactKeepingSafeIds(required: { text: string; redact: ChatTextRedactor }, optional?: { secretField?: boolean }): ChatTextRedaction`. Browser-safe JS build. Preserve the redactor's boolean and numeric count separately through ID restoration.

**Stays in OM** — Token-to-connection matching rules, secure paste UX and refusal/transport policy. The wrapper accepts a stricter injected redactor and explicit secret-field context. The caller sets text caps.

**Edge cases** — Pure precheck over capped text (lines 1–3,94–102). Distinguish readable prefixed IDs/slugs from credential-like or vowel-less prefixes, long mixed/hex/high-entropy shapes, and tokens split across lines or long space-delimited pieces (lines 25–30,46,65,78). URL removal and path-segment handling avoid garbage matches. An ID near a secret label stays exposed to the redactor. A known secret field bypasses ID shielding. Choose a collision-free stand-in and never restore one the underlying redactor removed (lines 103–120).

**Tests** — `packages/contracts/tests/chat-secret-shape.test.ts:11–81` has “finds one-word line runs and skips prose lines”, “does not gate ordinary prose”, “keeps prefixed ids and still removes other long words”, “does not touch credential-shaped prefixes”, “survives text that already holds the stand-in”, and “sends labelled secret answers straight to the redactor”, plus parameterized shapes. `apps/studio/tests/session.test.ts:18–23` “masks a wrapped Base64 token without masking a readable campaign ID” asserts the UI-facing `secretRedacted` result. Gaps: browser export verification and mixed multi-redaction counts through shielding and restoration.

**Delete after swap** — Delete `chat-secret-shape.ts` and both contracts re-export lines. Change imports in `apps/studio/src/features/chat-run/model/{session,chat-page-controls}.ts`, `apps/studio/src/widgets/om-chat/{token-paste,dock-draft}.hooks.ts`, `apps/server/src/integration-connection-card.ts` and `apps/server/src/inbound/owner.ts`, plus direct tests. Retain the Studio redactor adapter that selects the host redactor.

**Suggested Jini home** — `@jini-ai/core` redaction, browser and server entrypoints. Check first for existing opaque-shape and safe-ID hooks.

## 13. Versioned credential sealer

**Source** — `features/credentials/src/sealer.ts:1–108`, `ports.ts:20–27`, `types.ts:19–23`, `rules.ts:7–8,36–58` in the same feature, and `apps/server/src/composition/index.ts:58,690–713`.

**Keep** — `createCredentialKeyring(required: { loadMaster: (required: { configuration: KeyringConfiguration }, optional?: CallOptions) => Promise<Outcome<Uint8Array>> }): KeyringPort`. `createAesGcmSecretSealer(required: { keyring: KeyringPort; configuration: KeyringConfiguration; randomBytes: (required: { size: number }) => Uint8Array }): SecretSealerPort`. `KeyringPort.resolve(required: { configuration: KeyringConfiguration; version: number }, optional?: CallOptions): Promise<Outcome<Uint8Array>>`. `SecretSealerPort.seal(required: { reference: CredentialReference; plaintext: string }, optional?: CallOptions): Promise<Outcome<SealedSecret>>` and `open(required: { reference: CredentialReference; secret: SealedSecret }, optional?: CallOptions): Promise<Outcome<string>>`. `SealedSecret = { readonly ciphertext: string; readonly version: number; readonly aadDigest: string }`. Current configuration has `hkdfSalt`, `envVarName` and `keyFilePath` strings; reference has `scope: Scope`, `connectionId: string`, `version: number` (all readonly).

**Stays in OM** — Only this sealer is in scope. Keep scoped SQL, OAuth/broker and plugin-id configuration, master source permissions, OM scope/AAD encoding and error contract. Inject master loader, entropy and AAD/derivation-domain policy. Migration compatibility must preserve OM's existing version mapping and envelope for stored rows.

**Edge cases** — Validate configuration/version and require a 32-byte master and key. Versioned HKDF-SHA256 derivation and OM `gcm1.nonce.tag.ciphertext` envelope remain compatible over Jini's AES-GCM (lines 10–11,31–34). Cap plaintext at 64 KiB UTF-8, authenticate exact scope/version binding, require canonical base64url and correct nonce/tag sizes and fail closed. The already-derived key bridge deliberately disallows signing and a second derivation (lines 72–94).

**Tests** — `features/credentials/tests/sealer-compatibility.test.ts:21–32` “opens the old format and produces byte-identical ciphertext for fixed entropy” and “rejects noncanonical base64, short nonces and truncated authentication tags”. `sealer.tdd-1201.test.ts:35–155` includes “derives stable, distinct keys for seeded credential versions”, “enforces the UTF-8 capacity at the exact byte boundary”, “preserves a typed key resolution failure while opening”, and “refuses a modified authentication tag and still opens the intact envelope”. Gap: end-to-end rotation using persisted mixed-version rows via the swapped boundary.

**Delete after swap** — Remove `sealer.ts` and the two exports at `features/credentials/index.ts:7` after the Jini API can be bound directly using the OM compatibility callbacks. Retarget `apps/server/src/composition/index.ts:58,700,704` and imports in `tests/{acceptance,token,refresh-regressions,sealer-compatibility,sealer.tdd-1201,contract/adapters}.test.ts` under the credentials feature. Keep `ports.ts`, `types.ts`, `rules.ts` and `sql.ts` for OM.

**Suggested Jini home** — Check first, `@jini-ai/platform/secrets` over the existing `AesGcmSecretSealer`.

## 14. Development E2E harness

**Source** — `development/e2e/run.mjs:37–77,127–168,182–473`, `budget.mjs:3–72`, `cli-lock.mjs:16–108`, `claude-lock.mjs:13–113`, `agy-lock.mjs:14–186`, `opencode-lock.mjs:15–102`, `live-cli.mjs:24–39,123–158`, `evidence.mjs:7–126`, `picker-fixture.mjs:12–90`, `server.mjs:17`, `scenario.mjs:22,133–141,175–247,291–345`. `run.mjs` is the executable runner, with no exported runner factory.

**Keep** — The source is JavaScript. Proposed TS runner seam `runCase<T>(required: { setup: () => Promise<{ exercise: () => Promise<T>; collect: (input: { result?: T; error?: unknown }) => Promise<void>; close: () => Promise<void> }> }): Promise<T>`. Type the budget exports as `laneClocks(required: { options: { live?: boolean; liveCli?: boolean } }): { job: boolean; scenario: boolean }`, `startClock(required: { name: 'job' | 'scenario'; minutes: number; now?: number }): number`, `stopClock(required: { name: 'job' | 'scenario' }): void`, `assertWithinClocks(required?: { now?: number }): void`, `turnCount(required: { runs: readonly { calls: readonly unknown[] }[] }): number`, `assertTurnBudget(required: { runs: readonly { calls: readonly unknown[] }[]; limit?: number }): number`. Scope clocks to the runner instance. The current assertion exports `assertCliArgs`, `assertClaudeArgs`, `assertAgyArgs` and `assertOpencodeArgs` take `{ argv: string[] }`. Preserve lock launch contracts `launchCodex({ binary, base, codexHome })`, `launchClaude({ binary, base, host, claudeHome })`, `launchAgy({ binary, base, host })`, `launchOpencode({ binary, base, host })`. Keep read-only `query(required: { db: string; sql: string; params?: readonly unknown[] }): Record<string, unknown>[]`, `rows(required: { file: string }): unknown[]`, fixture inventory interception and picker witness hooks. The typed picker port should accept fixture inventory, discovery release and persisted-selection observation from the host.

**Stays in OM** — Scenario vocabulary/JSON, `fake-services/`, app boot/environment and route/selector details, model and spend policy, coverage/catalog rules, and all app-table SQL in `usage`, `runIds`, `runRecords` and operation receipt lookup. Inject setup/close/exercise, evidence collectors and native driver, lock profile/sign-in/allowed protocol policy, and picker inventory responses plus persisted-selection assertion. Each app chooses its own suite and budget policy. Keep the explicit skip decisions for missing live-lane credentials in the OM runner.

**Edge cases** — Live-lane clocks only, max 25 turns, 15 minutes per live scenario and 60 minutes per live CLI job (budget lines 3–46). Evidence must be retained before scratch cleanup even on failure (run lines 307–319); tests report verdicts after attempts (line 406). SQLite evidence uses the same native library as the writer and closes each read before polling (evidence lines 7–16). CLI checks reuse existing sign-ins with isolated scratch state, refuse unexpected launch args/config/scope and record bounded evidence. The picker fakes discovery only, exercising real settings and UI (picker lines 27–29), including delayed discovery and persistence.

**Tests** — `development/tests/e2e-live-lane.test.mjs:8–59` “caps one cloud AI scenario at 25 turns”, “fails waits at the started scenario deadline and ignores stopped clocks”, “applies the AI-lane clocks only to live lanes, never to scripted CI runs”, and “locks OpenCode to the exact Savant model and no extra arguments”. `development/tests/codex-lock.test.mjs:51–69` “launches with the isolated Codex home and the legacy skills gate set to false in TOML” and “refuses a second MCP server even with otherwise valid staged settings”. `claude-bridge-check.mjs` and `agy-bridge-check.mjs` are executable witnesses. Gaps: isolated runner/collector contract, concurrent clock independence, and dedicated picker fixture and native launcher contract suites.

**Delete after swap** — Delete `budget.mjs` and point `run.mjs`, `environment.mjs`, `scenario.mjs`, `chat.mjs` and the budget tests at Jini. Replace the generic runner portion of `run.mjs` with the runner import. Move the reusable checks/launch wrappers out of the four lock files and update `live-cli.mjs`, the two bridge checks and lock tests; keep the OM lock profile adapter. Replace `query`/`rows` in `evidence.mjs` with imports or re-exports while retaining OM SQL. Keep `picker-fixture.mjs` as scenario-specific data/locators feeding the shared fixture used by `server.mjs` and `scenario.mjs`.

**Suggested Jini home** — New dev-only `@jini-ai/testing` with runner, budget, CLI-lock, evidence and picker entrypoints.

## 15. Header-only image size

**Source** — `apps/server/src/composition/image-size.ts:1–54` and `addon-federation-generation.ts:14,271–275`.

**Keep** — `type ImageSize = { readonly width: number; readonly height: number }`; `imageSize(required: { bytes: Uint8Array }): ImageSize | undefined`.

**Stays in OM** — Scoped Library asset read, guarded-import byte budget and optional dimension attachment on the generation receipt. Pass the bytes to the pure function.

**Edge cases** — Header inspection only (lines 1–4). PNG IHDR big-endian, GIF little-endian, WebP VP8/VP8L/VP8X masks or size offsets, JPEG SOF segment walk excluding C4/C8/CC (line 44). Respect subarray offsets. Unknown, short, or zero-sized results return undefined. Format recognition is deliberately shallow and performs no full-file validation.

**Tests** — `apps/server/tests/image-size.test.ts:6–15` “reads intrinsic width and height from PNG, GIF, WebP and JPEG headers without decoding” covers VP8/VP8X, nonimage and zero width. Gaps: VP8L, sliced views, truncated and malformed segment/chunk lengths, JPEG fill/standalone markers and progressive SOF.

**Delete after swap** — Delete `image-size.ts` and both exports. Change `addon-federation-generation.ts:14,274` and `image-size.test.ts:2` to the Jini helper.

**Suggested Jini home** — Check first, `@jini-ai/media` or `@jini-ai/file-processor/image-size`.

## 16. OM federation additions

**Source** — `features/federation/src/{service.ts:14–193,admission.ts:7–66,ports.ts:4–51,validation.ts:9–132,json.ts:14–115,registry.ts:8–77,adapters/jini-transport.ts:1–193,adapters/remote-result.ts:23–47,adapters/wire.ts:1–157}`. `apps/server/src/composition/{addon-federation.ts:21–537,addon-federation-node.ts:7–69,addon-federation-generation.ts:19–296}`. The live add-on bind is `apps/server/src/composition/index.ts:944–951`; it uses OM tool dispatch and the wrapped Jini transports. The standalone `createFederationHost` is exercised by feature tests and has no production app caller on main.

**Keep** — Host orchestration additions `createFederationHost(required: FederationHostDependencies, optional?: { observer?: ObserverPort }): FederationHost`, `admitCall(required: { dependencies: AdmissionDependencies; context: CallContext; call: ExternalToolCall }, optional?: CallOptions): Promise<Outcome<Admission>>`, and `parseRemoteResult(required: { input: unknown }): Outcome<z.infer<typeof remoteResultSchema>>` as a candidate strict raw validation hook. Main dispatch seam `FederatedDispatchGatePort.dispatch(required: { context: CallContext; call: ExternalToolCall; execute: (required: { isCurrent: () => boolean }) => Promise<Outcome<ExternalToolResult>> }, optional?: CallOptions): Promise<Outcome<ExternalToolResult>>`. Catalog/lifecycle binding `bindAddonFederationSessions(required: Dependencies): Sessions` returns `ExternalMcpSessions` plus `invalidateCatalog(input: { pluginId: string }): void`, `transport: McpTransportPort`, `verifyOAuth: VerifyOAuth`, and `definitions(required: { context: CallContext }): Promise<Outcome<readonly OmToolDefinition[]>>`. For adoption expose host callbacks for admission, policy, final egress guard and operation outcome. Preserve the current OM signatures on its side. `FederationHost.invoke(required: { context: CallContext; call: ExternalToolCall }, optional?: CallOptions): Promise<Outcome<ExternalToolResult>>` and `reload(required: { context: CallContext; connectionId: string }, optional?: CallOptions): Promise<Outcome<ReloadReceipt>>` are declared in `features/federation/src/types.ts:47–50`.

**Stays in OM** — Scoped add-on ownership, trusted manifest/default-tool grants and host risk hints, jobs/checkpoints, exact confirmations and immutable approvals, durable single-use dispatch and audit, OAuth broker, tool names/schema overlays, generation pricing/allowance and Library save. Required ports are `connections`, `permissionGate`, `confirmation`, `approvalRepo`, `dispatchGate`, `audit`, `credentials`, `registry`, `transport`, `clock`, optional `observer` (service.ts:15–26). The server supplies broker access and fresh allowlisted native effects, verified generation quote/submit/poll and saved-media adapters.

**Edge cases** — Trusted catalog effects override vendor hints; recheck scope, admission, immutable approval and credentials before egress and fence even after async token/setup (service.ts:93–114 and addon-federation.ts:170–192). Buffer and validate raw response before projecting, preserve terminal failed versus unknown results and avoid replay. Intent audit must precede dispatch, failed completion audit can leave unknown (service.ts:117–130). Lazy single-flight scoped discovery, bounded cooldown retry on demand and disposal/revision on lifecycle change (addon-federation.ts:37–42,219–254). Reject stale schema/revision, repeated pagination cursors and invalid bindings. Bound native response bytes while retaining legitimate large catalogs (addon-federation-node.ts:26–45). Priced generation pins the exact request and submits once (generation lines 130,162,184).

**Tests** — `features/federation/tests/host.test.ts:66–153` includes “caller mutation during confirmation cannot change the card or outbound call”, “denies authority revoked during broker lookup at the final transport fence”, and “completion audit failure maps the dispatched result to unknown and prevents replay”. `jini-transport.test.ts:54,135,145,182` covers “revocation during the final asynchronous HTTP token lookup prevents tools/call”, “rejects an invalid isError field before Jini can normalize it”, “mixed text and HTTPS resource link project without fetching”, and “maps a stalled post-handoff call to unknown without retry”. `apps/server/tests/addon-federation.test.ts:144,391,419,493,553,564,577,655,820` includes “a priced Higgsfield image shows one credit card, submits once, polls and saves to Media”, “schema drift after catalog discovery denies tool egress and retains no stale callable”, and “resolves saved OAuth at every exchange, follows reconnect and refuses disconnected discovery until reload”. Gap: a conformance test with Jini's proposed host hooks across both transports and durable OM gates.

**Delete after swap** — Check first. No unconditional deletions. If host hooks land, retarget `addon-federation.ts` and `features/federation/index.ts:8–9` to the published strict transport wrappers for `createJiniHttpMcpTransport`, `createJiniStdioMcpTransport` and `listJiniHttpMcpTools`. Retire `src/adapters/{jini-transport,remote-result,wire}.ts` only after bounded validation and final fencing are parity-tested and their test imports are retargeted. Keep all three server composition files for OM-specific ports and behavior.

**Suggested Jini home** — Check first, `@jini-ai/mcp/federation` host hooks and strict projection.

## 17. Approval and picker state deltas

**Source** — `apps/studio/src/features/approve/ui/{ApprovalCard.tsx:12–117,ApprovalCard.hooks.ts:10–111}`, `features/approve/model/{rules.ts:9–36,reconcile.ts:1–30}`, and `apps/studio/src/widgets/om-chat/{ChatApproval.tsx:7–15,runtime.rules.ts:38–59,93–179,OMChatRuntime.hooks.ts:11–72,runtime-inventory.hooks.ts:7–22,OMChatPane.hooks.ts:237–252}` under Studio. OM re-exports `resolveChatPaneSelection` via `shared/ui/admin-kit.ts:23,88`. No OM implementation or invocations of `buildConfirmationSurface` were found. The state deltas below are evidenced by OM's local handling. Check Jini parity before deleting it.

**Keep** — Approval `type CardStatus = 'pending' | 'submitting' | 'recorded' | 'done' | 'failed' | 'expired'`, plus card validity as a separate gate. `reconcileApproval(required: { api: StudioApiPort; runtime: StudioRuntime; operationId: string; expiresAt: number; signal: AbortSignal }): Promise<CardStatus>`. Picker `pickerSelection(required: { settings: AssistantSettingsStatus | null; runtimes: readonly Runtime[] }): ChatPaneAgentSelection`; `runtimeChoice(required: { selection: ChatPaneAgentSelection; runtimes: readonly Runtime[] }): { provider: string; model: string; effort?: string } | null`; `runtimeReadiness(required: { sample: boolean; status: AssistantSettingsStatus | null; selected?: Runtime; choice: ReturnType<typeof runtimeChoice>; t?: RuntimeText }): { ready: boolean; checking?: boolean; notice: string }`. These are the local state contracts feeding the shared surfaces.

**Stays in OM** — Spend/post review, copy and choice authority. Inject exact card validation, submit/read-operation, timers, genuine-user gate and exposure callbacks into the candidate approval state layer. Keep runtime settings API, opaque owner/provider identifiers, install/sign-in diagnostics, runtime policy and write authority in OM. The picker gets inventory facts and current/settled persistence state, then invokes the host's selection save and rescan callbacks.

**Edge cases** — Approval deltas: invalid, expired at equality, in-flight (synchronous duplicate suppression), recorded/awaiting action, done after durable reconciliation, locked failure pending fresh card, and preview receipt. At 15 s abort then consult durable operation status instead of replaying (ApprovalCard.hooks lines 12,37–66). Replacement/unmount aborts writes, Strict Mode replay suppresses duplicate exposure (lines 25–29,93–109). Picker deltas: explicitly unselected/sandbox, pending/recoverable discovery, unavailable CLI still browsable with runtime-level effort, missing saved model blocks sending despite a visible fallback, retired effort follows advertised default, and pending save/queued selection or rollback without replacing the confirmed choice. Keep composer usable while sends are blocked (runtime.rules lines 38,135–179 and OMChatPane.hooks lines 243–244).

**Tests** — `apps/studio/tests/approval-card.tdd-1201.test.ts:155–259` includes “records exactly one Allow from repeated keyboard and pointer decisions”, “keeps an unconfirmed card locked and accepts a deliberate decision on a fresh server card”, “aborts on the submission deadline and reads the operation instead of a late reply”, and “aborts an in-flight decision when the host replaces its card key”. `approval-ui.test.ts:113–165` covers exposure replay and expiry. `om-chat-runtime.tdd-1201.test.ts:73,112,233,306,314` includes “resolves a settled CLI discovery before saving its placeholder choice”, “keeps the manual runtime choice when the automatic selection is already saving”, “R20 keeps the sandbox picker unselected when the available CLI has no advertised model”, and “R21 presents the runtime effort options for an unavailable CLI without models”. `runtime-selection.tdd-1201.test.ts:120,141,165` covers persisted rollback and queued edits. Gap: explicit parity tests against the published Jini surfaces for these states.

**Delete after swap** — No unconditional deletions. After parity, move `CardStatus` and `reconcileApproval` out of `model/reconcile.ts` and use Jini status in `ApprovalCard.hooks.ts`. Replace `pickerSelection` and `runtimeReadiness` and their private projection helpers in `runtime.rules.ts` after Jini exposes these inputs. Retarget `OMChatRuntime.hooks.ts` and `runtime-inventory.hooks.ts`; retain `ChatApproval.tsx` and spend/post rules.

**Suggested Jini home** — Check first, the confirmation surface and `@jini-ai/chat/react/chat-pane` selection helpers.

## 18. Keyed pacer and browser safety wrapper (design-first, held)

**Source** — `apps/server/src/composition/egress-lane.ts:1–181`, `index.ts:864` and `agent-plugin-backends.ts:1,51,677–725,1535–1557,1692–1699`. Browser `features/browser/src/{service.ts:12–269,actions.ts:9–219,rules.ts:6–175,tab-registry.ts:9–92,ports.ts:4–30,download-handoff.ts:25–55}` and `apps/server/src/composition/browser.ts:185–196`.

**Keep** — Pacer mechanics: `createEgressLane(required: { clock: ClockPort; wait: PluginCapabilityDependencies['wait'] }): { run<T>(input: LaneCall<T>, options?: CallOptions): Promise<Outcome<T>>; runReport<T>(input: { key: string; attempt?: EgressAttempt; work(): Promise<Outcome<T>> }): Promise<Outcome<T>>; defer(input: { key: string; untilMs: number; attempt?: EgressAttempt }): void }`. Here `LaneCall<T> = { key: string; attempt?: EgressAttempt; effect: 'read' | 'write'; work(required: { markStarted(required: Record<string, never>): Outcome<void>; observeResponse(required: { response: Response }): void }): Promise<Outcome<T>> }` and `EgressAttempt = { reachedWire: boolean; refused: boolean; cooldownUntil?: number; throttled?: boolean }`. Generalize key, quotas and cooldown decisions through callbacks, and keep actual-start accounting at the I/O handoff. Browser `createBrowserService(required: BrowserServiceDeps): BrowserService`, `type BrowserService = ReturnType<typeof createBrowserService>`. Candidates include `classifyCommit(required: { action: BrowserAction; element?: BrowserElement; dialogMessage?: string }): CommitClass` and `untrusted(required: { origin: string; text: string }, optional?: { maxLength?: number }): UntrustedText`. Preserve the wrapper's driver capability checks, Stop-all cancellation, explicit checked commit path, tab/handoff isolation and secret-masking boundary.

**Stays in OM** — Pacer owns no safety lock. OM supplies key derivation, per-account policy, the 1 s/16 waiter/1024 key limits, read refusal/write allowance during cooldown, local report occupancy, vendor outcomes and `cooldownRefusal(required: { untilMs: number; now: number }): Extract<Outcome<never>, { ok: false }>` message. Browser retains owner/service rules, shared-tab settings, persisted Stop latch, posting accounts, exact server approval and paid-action handoff, audit format and Media/Library storage. Inject the driver resolver, scope/task and operation authorization, stop state read/write, untrusted data policy, audit/digest, file and confirmation callbacks. Keep OM's current trust decisions at the host boundary.

**Edge cases** — FIFO per key with parallel keys, cancellation releases queue admission, spacing is measured at actual fetch start, idle state survives until spacing/cooldown expires, 429 Retry-After accepts bounded future delta/date and monotonic local feedback (egress lines 1,24–39,124–145). Keep safety's account barrier outside the held lane. Browser Stop aborts even queued opens, handoff prevents agent writes, scopes hide tabs from unrelated chats, credentials remain protected on both reads and writes, and commit rechecks current target/label and audits before effects. Unknown receipts never become success without evidence. See service lines 33–50,213–225, tab-registry lines 61–70 and rules lines 66,78,101–104,165–175.

**Tests** — `apps/server/tests/egress-lane.test.ts:33–135` includes “serializes same-key work and spaces starts; another key runs in parallel”, “slow preflight cannot compress actual fetch starts or stamp a refusal”, “rejects the seventeenth waiter and cancellation immediately frees admission”, and “keeps cooldown feedback local to a key and monotonic, while writes still run”. `features/browser/tests/{rules,service,stop-queue}.test.ts` includes “classifies exact form submits even when their button has a neutral label”, “fails closed when the intent audit fails and never upgrades unknown receipts”, and “stops every pending open before an effect and keeps future commands stopped”. Gaps: pacer clock jump and failure/cleanup combinations, and cross-backend cancellation/commit parity under the proposed policy ports.

**Delete after swap** — Held. Zero deletions and call-site changes. Future candidates are the pacer state machine under `createEgressLane` with the current composition binding retained, and reusable masking/classification/registry mechanisms inside the existing OM browser policy wrapper.

**Suggested Jini home** — Check first, keyed pacing under `@jini-ai/sidecar` or the shared scheduling layer, and the browser driver safety layer.

## 19. Plugin deadline signal

**Source** — Each path below is relative to `content/agent-plugins/<plugin>/io.github.ainsep.openmarketing/`. The direct inline `AbortSignal.timeout` compositions are:

| Plugin | File and lines |
| --- | --- |
| Apple Search Ads | `src/transport.ts:125` |
| Dropbox | `media-share.mjs:19` |
| Google Ads | `src/transport.ts:43–45` |
| Google Workspace | `media-share.mjs:24` |
| Meta Ads | `src/read-capabilities.ts:101`, `src/instagram-fetch.ts:53`, `src/campaign-translation.ts:138,228`, `src/ad-image.ts:35` |
| Microsoft Ads | `src/capi.ts:132`, `src/capabilities.ts:48` |
| TikTok Ads | `src/transport.ts:60` |

Named or injected deadline variants are in Amazon Ads `src/transport.ts:132`, Amazon SES `src/transport.ts:75` and `src/mail.ts:284`, Google Ads `src/transport.ts:185`, Google Business Profile `src/main.ts:55`, HubSpot `src/transport.ts:68`, Kakao Ads `src/transport.ts:90`, LINE Ads `src/transport.ts:92`, LinkedIn Ads `src/transport.ts:187`, Microsoft Ads `src/transport.ts:30,109,241,253`, Naver Ads `src/transport.ts:125` and `src/campaign-deployment.ts:149`, Pinterest Ads `src/transport.ts:81,127`, Reddit Ads `src/transport.ts:80,184`, Resend Email `src/transport.ts:69`, Snapchat Ads `src/transport.ts:111,178`, Twilio SMS `src/transport.ts:79` and `src/broadcast.ts:143,163`, VK Ads `src/transport.ts:32`, WhatsApp Business `src/transport.ts:112` and `src/broadcast.ts:117,136`, X Ads `src/transport.ts:174,405`, and Yandex Direct `src/transport.ts:158` and `src/campaign-deployment.ts:170`.

**Keep** — Proposed `deadlineSignal(required: { timeoutMs: number }, optional?: { signal?: AbortSignal; createTimeout?: (required: { timeoutMs: number }) => AbortSignal }): AbortSignal`.

**Stays in OM** — Per-operation duration, injected test/operation clock, caller cancellation, and error/reconciliation policy. Preserve deliberately absent deadlines and independent soft/total signal composition at those callers.

**Edge cases** — Preserve timeout versus caller abort reasons, pre-aborted caller behavior, deterministic already-aborted priority and the single-signal case. Preserve when the timer starts. Google Ads documents that caller cancellation may only shorten its 30 s deadline (transport.ts:42). TikTok includes credential resolution in the same deadline (transport.ts:57) and Apple covers the body read too (transport.ts:120,148). Existing injected paths can omit a deadline. Underlying cancellation scope is operation-specific, including post-dispatch unknown versus safe read refusal.

**Tests** — `tiktok-ads/.../tests/transport.test.ts:165,320` “sets the call-time Access-Token header on a fixed GET and propagates a deadline” and “passes the caller signal unchanged to canonical read transport without an ambient timeout”. `apple-search-ads/.../tests/adapter.tdd-1201.test.ts:137` “classifies the Apple network deadline as unavailable”. `microsoft-ads/.../tests/read.test.ts:51,58` “uses the injected 15-second RPC timeout without retrying” and “expires an in-flight RPC when the injected total deadline fires”. Gap: shared helper contract for already-aborted priority and timeout reason with or without caller signal.

**Delete after swap** — Replace 12 inline compositions at the listed sites. No file deletion. Keep the Google Ads helper as its 30 s policy wrapper if still shared by its local call sites. Convert named variants only where the deadline factory and absence semantics match.

**Suggested Jini home** — Check first, `@jini-ai/core` abort/deadline primitive.

## Extraction size

Deleted lines refer to existing production-source lines retired or replaced after the swap, excluding tests, generated artifacts and new adapters. Ranges with `~` are implementation estimates. Conditional and held swaps have zero unconditional deletions.

| Item | Size | Jini home | OM lines deleted |
| --- | --- | --- | ---: |
| 1. Window centering | S | desktop-host/electron/usability | 18 |
| 2. CLI workspace and images | M | agent-runtime | 34 |
| 3. Chart palette | S | charts-echarts/charts-recharts | 3 |
| 4. SQLite trace loader | M | diagnostics | ~58 |
| 5. Server supervisor | L | sidecar | ~175 |
| 6. Rotating log | S | diagnostics log sink | 54 |
| 7. Process sampler | M | sidecar CPU sampler | ~65 |
| 8. Calendar store port | S | agent-plugins/calendar, check first | 2 |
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
| 19. Deadline signal | S | core, check first | 12 replaced |
