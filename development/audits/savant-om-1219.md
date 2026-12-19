# Open Marketing · Savant audit · 12-19

Reviewed main `7ded9274dca897013f688de6a2c4f066be8cd137`. For each PR I compared `gh pr view --json mergeCommit,files` and `git show` with the surviving implementation and tests. References below use this main revision. #52 was excluded.

| PR | Merge | Decision | Reason |
| --- | --- | --- | --- |
| #20 | `415e31d3` | Fix | The sidebar test can pass with inaccessible navigation links. |
| #24 | `f703755c` | Fix | The new store can discard unsent work during restoration, migration and subsequent writes. |
| #26 | `06050dfd` | Fix | A failed plugin can remain busy and then vanish behind a generic catalog error. |
| #27 | `92b11707` | Fix | Identical replies render differently depending on where the stream splits. |
| #37 | `8e440114` | Keep | The scoped selectors disambiguate Auto and the test checks the store, persisted choice and dialog radio at `apps/studio/tests/work-mode-menu.test.ts:22-32`. |
| #39 | `817d8e76` | Fix | Both readiness waits can proceed without satisfying their time constraints. |
| #41 | `3a58708c` | Keep | The fixture rejects unadvertised writes and checks the concrete saved model and notice at `apps/studio/tests/om-chat-runtime.tdd-1201.test.ts:42-48` and `:76-85`. |
| #43 | `83acea08` | Fix | Keep the Workspace mapping and strengthen the save and enable assertions. The projection now has cyclomatic complexity 11. |

## Evidence and scope

I read `AGENTS.md`, `development/COMMON.md`, Jini's README and capability index, and checked the relevant Jini UI implementation. No equivalent replacement verified. In particular, `@jini-ai/ui` 0.7.31 exports `mcp-ui/credential-card`, but [buildPluginCredentialForm](https://github.com/AINSEP/Jini/blob/main/packages/ui/src/features/mcp-ui/credential-card.ts#L20-L36) adds a fixed token field. Workspace requires clientId and clientSecret. The apply helper expects an existing form.

I used scoped static checks and isolated in-memory probes with simulated storage, clocks and I/O. I did not run the application suites. The acceptance tests below are proposed. No verified security issue or user-visible raw TypeError in the reviewed changes.

## Findings

### #20

**F1 · Medium · `apps/studio/tests/sidebar-layout.browser.test.ts:35-45`**

The browser test checks overflow dimensions and toggle position without proving the links moved. A later rule setting both axes to clip leaves scrollHeight greater than clientHeight, ignores the scrollTop assignment and keeps the toggle stationary. The declaration test still sees the original rule. Use a wheel over the list, observe positive scrollTop and verify the last link enters the visible list while the toggle stays pinned.

### #24

**F2 · High · `apps/studio/src/widgets/om-chat/dock-draft.hooks.ts:118-128,138-143,161`**

When a mounted chat has its own draft A and a pending draft B exists, the hook chooses A for display but writes B over A and deletes pending. The next save of A erases B. I observed that sequence with the extracted helpers and a valid two-entry map. Even an ordinary save of a named chat deletes pending unconditionally. Prefer the chat's own value without touching pending. Consume pending only on a matching reattachment and only if the value actually adopted is the one being removed.

**F3 · High · `apps/studio/src/widgets/om-chat/dock-draft.hooks.ts:84-97,112-115`**

The writer accepts a 76-character conversation ID. Its prefixed key is 81 characters, exceeding the reader's 80-character cap. The record fails validation as a unit. With no legacy entry, saving another draft then replaces every earlier chat's draft. Conversation summaries accept up to 256 characters via `packages/contracts/src/api/index.ts:242` and `packages/contracts/src/values/index.ts:3`. Validate the suffix with the shared ID schema on both paths and salvage independently valid entries.

**F4 · Medium · `apps/studio/src/widgets/om-chat/dock-draft.hooks.ts:94,103-108,162-163`**

Migration removes v1 before committing v2. A quota failure writing the larger envelope loses the only copy and skips restoration. Separately, malformed v2 JSON throws before fallback on every edit, disabling persistence for the tab. Parse each version defensively, restore validated text even if migration cannot persist it, and retire v1 only after successful replacement. Allow the next valid write to repair unreadable v2 data.

### #26

**F5 · Medium · `apps/studio/src/widgets/om-chat/api-keys.rules.ts:35-49` and `apps/studio/src/widgets/om-chat/ApiKeysDialog.hooks.ts:14-25,40-47`**

A failed status outcome loses its code and skips onRow. With one failed plugin and another slow one the failed row still says busy. When the batch finishes, it disappears and “API keys could not be loaded.” appears even if the other card works. Return a typed failure for each affected plugin, clear busy immediately, retain successful rows and render a specific safe message with a stable code. Distinguish list failure from partial failure.

### #27

**F6 · Medium · `apps/agent/src/runtime/model.ts:96-101,162-163`**

Whitespace-only chunks bypass normalization while leaving the boundary armed. After a step, one chunk containing a newline then Next produces two leading newlines. Splitting immediately after that newline produces three, as confirmed with the current function. Buffer boundary whitespace across chunks, normalize once when content arrives, preserve indentation and flush at end according to the same rule. Leave ordinary text deltas alone.

### #39

**F7 · Medium · `development/e2e/checkpoints.mjs:31-46,53-55`**

A continuously leased evaluation still let the simulated wait resolve at 25 seconds. Completion between snapshots can then look like a user change. The query also counts every future retry, although `features/jobs/src/sql.ts:204` claims retries only when due. Use the worker's time basis for pending and retry rows, distinguish locks from permanent query errors and fail with a coded timeout before hashing if work remains. Keep leased and dispatching rows in the wait.

**F8 · Medium · `development/e2e/journeys.mjs:193-214`, `development/e2e/run.mjs:108-123`, `development/e2e/environment.mjs:15`**

The deadline only gates starting a probe. Two 85-second requests separated by one second allowed success at 171 seconds in a simulated run. Each request has its own 90-second budget. Also, an unsuccessful HTTP outcome throws before the probe can read retryable, so a permanent refusal can consume the whole wait. Propagate a shared deadline signal through fetch and body consumption, reject late success and retain typed permanent errors. Report a specific readiness error code.

**F9 · Medium · `apps/server/src/alerts/jobs.ts:14-17,108-114,135-140` and `apps/server/src/composition/alerts.ts:29,47-50`**

The fixture override is documented as lengthening the 900,000 ms interval. It accepts 60,000 ms, which at a contemporary epoch produces a valid slot and schedules a scan every minute. The fixed slot bound also cannot ensure safe multiplication for longer intervals. Validate a safe integer at least as large as the default and check each computed due time before enqueuing. Return invalid_input with an interval-specific message. The default production cadence is unchanged.

### #43

**F10 · Medium · `apps/server/tests/integration-connection-card.test.ts:53-58,102-114`**

The Workspace enable double succeeds for any ID and returns the unrelated fixture plugin. The test checks only call count and a receipt whose connection ID is constructed before persistence at `apps/server/src/integration-connection-card.ts:48-56`. Enabling another plugin once or returning success without writing the Workspace row would satisfy these assertions. Check the exact enable request and read back the Workspace connection through the fixture store. Keep the real manifest and exchange.

## Cyclomatic complexity

ESLint 9.39.1 classic complexity, limited to the PR file lists and functions with surviving edits. Counts are merge parent → merge → audited main. Each row identifies the concrete case exceeding the requested threshold. These are maintainability findings under this order. COMMON §5 treats this metric as advisory. No runtime failure is inferred from a count.

| Finding | Location | Count | Case and remedy |
| --- | --- | --- | --- |
| C1 · Medium · #27 | `apps/agent/src/runtime/cli-attempt.ts:22` | 12 → 12 → 12 | nativeEvent still combines envelope rejection, step boundaries and tool evidence. Separate payload routing from envelope validation while retaining tool evidence. |
| C2 · Medium · #39 | `apps/server/src/composition/index.ts:363` | 24 → 24 → 24 | bootServer receives the new interval at line 538 amid startup and failure branches. Separate resource acquisition and startup phases with one cleanup owner. |
| C3 · Medium · #39 | `development/e2e/scenario.mjs:177` | 65 → 66 → 66 | chromeReady at line 213 adds another switch arm. Dispatch validated step names through a complete handler map with an explicit unknown-step failure. |
| C4 · Medium · #39 | `development/e2e/server.mjs:194` | 12 → 12 → 12 | main wires the interval at line 222 alongside fixture decisions. Move fixture I/O selection into a tested factory. |
| C5 · Medium · #43 | `apps/server/src/composition/agent-plugin-overlay.ts:48` | 6 → 11 → 11 | Public and secret overrides add independent branches to OAuth conversion. Separate field replacement from kind conversion and preserve their order. |

## Sol fix jobs

Each limit includes additions and deletions across implementation and tests. Start with the specified failing check on main. For complexity-only work use a scoped measurement as a review check, without adding a repository gate.

| Branch | Limit | Findings | Red first and acceptance |
| --- | ---: | --- | --- |
| `fix/savant-sidebar-1219` | 100 | F1 | With clipping temporarily injected into the browser fixture, the strengthened wheel test must fail. Remove the override and prove the last link becomes reachable with the toggle stationary. |
| `fix/savant-drafts-1219` | 420 | F2–F4 | Mount with A and B, echo setDraft and require both to survive. Round-trip 76- and 256-character IDs alongside a short ID. Force a v2 quota failure and require v1 recovery. Start with malformed JSON and verify the next edit survives reload. Retain token rejection and the 20-entry bound. |
| `fix/savant-key-status-1219` | 320 | F5 | Reject one status while a sibling is deferred. Require an immediate named, coded failure, then a usable sibling and no global failure. Check abort and list failure separately. |
| `fix/savant-stream-1219` | 320 | F6, C1 | Compare joined output for every split of the same newline-prefixed reply after a step. Require equality on both adapters, unchanged in-step whitespace, retained tool evidence and nativeEvent at most 10. |
| `fix/savant-alert-wait-1219` | 240 | F7 | Hold a lease through the deadline and require a coded failure before any snapshot. Verify a future retry returns immediately, a due retry waits and a temporary lock recovers. |
| `fix/savant-chrome-wait-1219` | 220 | F8 | Simulate two 85-second attempts and require cancellation by 120 seconds. Require one attempt on permanent refusal and successful recovery on a transient error. |
| `fix/savant-alert-clock-1219` | 250 | F9 | Enqueue with a one-minute override and expect invalid_input with no insert. Reject unsafe products. Verify default and long fixture slots through worker succession. |
| `fix/savant-boot-1219` | 580 | C2 | Measure bootServer above 10 first. Exercise failed startup after DB acquisition and normal shutdown, verify each resource closes once and check the interval reaches workers. Remeasure each extracted phase at most 10. |
| `fix/savant-steps-1219` | 440 | C3, C4 | Record both counts above 10 first. Verify every admitted step has a handler, unknown steps fail and chromeReady invokes exactly one readiness journey. Check clock injection in normal and offset fixtures and remeasure both functions at most 10. |
| `fix/savant-workspace-1219` | 240 | F10, C5 | Make the strengthened test fail against wrong-ID enable and no-write success doubles separately. Verify the actual Workspace row and exact enable target, retain unaffected card fields and measure projection at most 10. |
