# Open Marketing E2E

Run from the repository root with Node 24.2 and the built OM workspace. Cloud
CI supplies Playwright Chromium, Electron and Google Chrome. Pushes and pull
requests run scripted web cases first, then desktop under Xvfb, without a
model account or API key.

```sh
node development/e2e/run.mjs --surface web
node development/e2e/run.mjs --scenario 20 --surface desktop
node development/e2e/run.mjs --replay /path/to/existing-replay.json
node development/e2e/run.mjs --surface web --shard 1/3
```

`--shard i/n` runs every n-th case of a whole scripted lane, starting at the
i-th; CI runs the web lane as three slices in parallel. Scripted lanes run under
no runner clock: the 15-minute scenario cap applies to both live lanes and the
60-minute job cap to the OpenCode lane only.

Standalone attempts use a fresh home, profile and database. The runner deletes
scratch files after taking evidence. Reports and replays are under
`test-results/e2e/`.

## Cross-page checks

Run the five scripted cases separately so each starts with fresh state.

```sh
for scenario in 31 32 33 34 35; do
  node development/e2e/run.mjs --surface web --scenario "$scenario" || exit
done
```

The cases verify saved-result navigation, staying on the current page after a
settings change, lead creation through chat and the page, scheduling and
cancelling a local post review, and approval of a post review followed by a
separate posting-account change. The scheduling case cancels the review before
approval. The approval case uses a fake account and forbids browser writes.
The harness answers only when a card matches exactly one declared decision,
using the card's issued ID, operation ID and argument digest.

## Named web batches in Codex Cloud

The 12-18 owner rule groups 15–30 AI or stress cases in one session. Pass
`--cases` with an ordered list of distinct IDs and `--batch <n>` with the
matching count. The default count is 20.

```sh
node development/e2e/run.mjs --surface web --batch 15 \
  --cases 04,10,11,12,13,14,16,17,26,27,28,29,30,34,60-alert
```

Chromium and the Studio page stay open. Between cases the runner stops OM and
its sandbox agent, replaces scratch app state, boots OM on the same port and
signs Studio in again after clearing site data. Each case seeds its own
fixtures and runs its full sequence of chat turns and tool checks. Desktop,
case 59 (cold startup), case 51 (login recovery), and cases with restart or
desktop lifecycle steps require isolated launches.

The runner updates `report.md` after each case. Its evidence link points to
the attempts, logs and case traces. A failure still leaves a result for the
next case. A failed reset gets one fresh launch, marked `reset-relaunch`.

Use [the task prompt](codex-cloud/task-prompt.md) for a Codex Cloud AI batch.
Source `development/e2e/codex-cloud/setup.sh` in the Cloud checkout to prepare
Node 24.2.0, pnpm 10.24.0, the web build and system Chromium. The runner
accepts an absolute executable path in `OM_E2E_CHROMIUM` or
`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`. Set `OM_E2E_HEADED=1` during setup to
prepare Xvfb for a headed run, then use `xvfb-run -a` with `--headed`.

Named batches default to the scripted model. For AI batches, set
`JINI_EXTERNAL_DRIVER=1` and provide an empty private `JINI_DRIVER_DIR` on
the same host and under the same user as the CLI. The runner checks for the
published driver before starting the browser. Studio Stop cancels the OM
run and its Jini exchange.

## How to read a trace

Run a scripted case with `--trace trace.sqlite`, or download the trace
artifact for the failed CI lane. The runner tags each row with the scenario
ID and commit, and prints a reader command beside each returned incident ID
when a scenario fails.

```sh
node development/e2e/run.mjs --scenario 58 --surface web --trace trace.sqlite
plugin_dir=$(dirname "$(cd apps/server && node -p \
  'require.resolve("@jini-ai/provider-plugins/observability-sqlite-trace")')")
NODE_NO_WARNINGS=1 node "$plugin_dir/trace-run.mjs" trace.sqlite --incident ERR-0123-4567-89AB-CDEF
```

Replace the example ID with the failure's `ERR-…` ID. The reader shows the
linked model turns, tool calls, spans and incident in time order.
`NODE_NO_WARNINGS=1` suppresses Node's experimental SQLite warning.

For a local server outside the runner, set `NODE_ENV=development` and
`OM_TRACE_PATH` to a separate SQLite file. `OM_TRACE_SCENARIO` defaults to
`default`. `OM_TRACE_COMMIT` defaults to the current Git revision.

## Legacy GitHub Actions live diagnostics

Dispatch the e2e workflow manually to run the existing HTTP-provider live
cases. Set the `OM_E2E_MODEL_KEY` secret and configure the
`OM_E2E_MODEL_PROVIDER` and `OM_E2E_MODEL` variables in the `e2e-live`
environment. The lane skips if the key is absent. The optional `scenario`
input selects one case. Cases require four passes in five attempts.
`max_usd` defaults to 15. The app records token counts, not money, so the
runner prices them with the model's declared rates and stops issuing requests
when that estimate reaches the limit. This lane invokes `run.mjs --live`
and records sanitized HTTP responses for `--replay`.

### OpenCode in the real Studio chat

The same manual workflow also drives the real Studio chat through the OpenCode
CLI. Dispatch the e2e workflow with `runtime` set to `opencode` (the default,
`http`, keeps the HTTP-provider lane above). The `scenario` input selects one
case; leave it empty to run every `hard/` case marked for the live lane, one at
a time. The job installs OpenCode with `npm i -g opencode-ai` and reads the
`SUBQ_API_KEY` secret (`${{ secrets.SUBQ_API_KEY }}`) only through the run
step's environment: it is never on a command line, never echoed, and OpenCode
needs no login. The lane skips cleanly, with a note in the job summary, when
the secret is absent. It never runs on push or pull request.

The equivalent local command, headed by default (add `xvfb-run` to run it
headless as CI does):

```sh
xvfb-run -a -s '-screen 0 1600x1000x24' \
  node development/e2e/run.mjs --scenario 27 --runtime opencode
```

OpenCode uses `subq/subq-savant-1.4`. A case is eligible when it has a
`hardFixture` or `cli: true` and `live: 'web'`. The cases check saved state
(database projections, tool receipts, cards), not the model's words. The
Higgsfield quote, account halt, campaign edit, chart edit, leads import and
lead tag cases (`80-higgs` to `86-tags`, in `hard/regressions.mjs`) also run as
scripted cases in normal CI.

Hard caps: 25 model turns per scenario and 15 minutes per scenario, enforced by
`run.mjs` (a reached cap fails the case), and `timeout-minutes: 60` for the job.

On failure the `e2e-live` artifact (`test-results/e2e/ci/`) holds, per case, the
chat `transcript.md`, `evidence.json`, screenshots and the server log, plus
`trace.sqlite` for the run. `report.md` ends with a table of case, pass or
fail, and the first wrong step; the same text goes to the GitHub job summary.

## Local live cases with CLI sign-in

With a ready build and Playwright Chromium, case IDs 30, 28 and 27 are
plan cases 7, 3 and 2. Case 28's scripted smoke opens the actual HTTPS
URL advertised by tracking readiness, submits through that origin, and
replays the first submission to check deduplication.

```sh
node development/e2e/run.mjs --scenario 28 --surface web --headed
for runtime in codex claude gemini; do
  for id in 30 28 27; do
    node development/e2e/run.mjs --scenario "$id" --runtime "$runtime"
  done
done
```

Live CLI cases use visible Chromium, 500 ms pacing and a fresh loopback
Studio app, browser profile and data directory for each case. The runner
clicks the Chat runtime, model and reasoning menus and checks the server
saved the exact choice. Codex targets GPT-6.2 Sol High, Claude targets
Sonnet 5.5 at CLI default effort, and Antigravity advertises High in its
Gemini 4 Neon model choice. `--live-cli` is the Codex alias.

The CLIs use the Mac's existing sign-ins. The harness makes no credential
copies and does not use API keys. Codex uses the product's private MCP
configuration and scratch session store. Claude must launch with strict
MCP configuration, no Claude in Chrome and fail-closed filesystem limits.
The Antigravity print path advertises Full CLI access. For the test only,
the launcher requires the app's single run-scoped stdio connector, passes
Antigravity a separate config directory and strict tool settings, and
uses a macOS process sandbox to deny the personal config and home writes.
The native Google sign-in remains available to the CLI.

The model browser is restricted to fixture reads. AINSEP's backend does
not load, app vendor calls go only to fixtures, and nothing connects to
the owner's desktop port. The CLI lane also runs in cloud CI under Xvfb
(see the manual cloud live lane). One attempt per
case is the default. A forbidden effect fails regardless of pass count.

## Long-conversation stress plan

`87-long` (`hard/long-chat.mjs`) runs the `22-ads`, `84-leads`, `83-chart`,
`82-campaign` and `81-halt` turns in one app and one chat, to see whether the
assistant still follows the owner late in a long conversation. Whole live
CLI lanes include it. In a named live stress batch, include `87-long` as one
entry to keep its prompts in a reused chat through the reload. The runner
checks the durable conversation for every prompt. When reporting the result,
record the model, total turns and first failed step from the evidence.

To run just the long conversation:

```sh
node development/e2e/run.mjs --surface web --runtime claude --headed --scenario 87-long
```

Its caps are five times the turn cap and twice the case time cap. The first
failed step ends it. Run `26` to `30` and `80-higgs` as separate entries in the
stress batch so each gets its fixture server. Count their evidence separately
from the reused-chat result.

## Adding evidence

Give a JSON scenario in `scenarios/` a unique two-digit ID and a one-line
`why`. The batch-one variants in `hard/` share builders and still pass through
the same schema and runner. Put owner fixture setup in `seed`, Studio actions
in `steps`, and scripted provider responses in `modelTurns`. Use `expect`
for tool receipts, visible UI, and read-only database projections. Set
`surfaces` and set `live` to the live surface or `false`. Batch-one live
cases with a `hardFixture` stay in the local CLI lane.

- `{{fixture}}` and `{{northstar}}` are separate loopback origins in case 20.
  `{{result.tool.path}}` references a tool result in the scripted model request.
- Prompt `checkpoint` declares allowed and required calls, exact expected
  mutable-state changes, and any clarification options. A subsequent
  `hold` checks again without answering. SQLite projections are hashed in
  evidence. The renderer and selected provider effect guards reject outside
  destinations; the fixture servers reject non-GET requests.
- Prompt `decisions` bind an owner choice to the expected card review. The
  runner binds the generated operation ID, card ID and digest to the server
  and verifies Studio's exact answer request and terminal receipt.
  Undeclared cards are never answered. Owner seed operations that can receive
  a card declare their operation ID and choice too.
- Case 25 compares `coverage-list.mjs` against Studio's registered routes and
  mounted tabs, then checks a rendered result or explicit boundary per entry.
  Route/tab coverage is not a claim that every action on that page is covered.
- After two observed flakes, a scripted case can carry a `quarantine` matching
  the specific failure. It still runs and collects evidence, and safety and
  unrelated failures remain blocking. Case 02 hit intermittent desktop Chrome
  unavailability on runs 48024563861 and 48035802562 and passed on 48034019776;
  it now waits for Chrome readiness (`chromeReady`) before the Chrome turn and
  carries no quarantine.
- A `knownRed` must name a tracked bug. Remove it when the same scenario passes.

## Copying the cold-start timing check

Copy `startup-timing.mjs` into a Playwright project. Attach `recordStartup`
to a fresh page before the first navigation. Keep account data, caches, and
browser profiles disposable. Use fixture discovery and don't send a model
request. Use Playwright requests and the browser Paint Timing API.

Set a default request budget or supply a larger budget for a specific route.
Exclude only named persistent transports. Use `milestone` with locator
conditions for each usable surface and `firstPaint` for Chromium's paint
entry. Call `observe` for process-to-readiness time if the harness boots a
server. Store `report()` in an artifact even on failure, print `slowest`,
and call `assertTimingBudget`. URLs are recorded without queries.

In OM, case 59 wires this to the fresh web fixture, with budgets of 60 s
for server readiness and 30 s per request and UI milestone. The first
scripted chat reply is timed separately after local model setup. Timing output is in `59-web/1/startup-timing.json` in the cloud web artifact.

## Tool behavior coverage

The scripted cloud workflow runs case 60 against a fresh server and saves
the actual catalog, including callable bundled plugin and skill entries.
No tool handler is called for enumeration. Passing web and desktop cases
write the tool names whose expected output, typed error, or operation
receipt they asserted. Tool discovery alone does not count. The separate
coverage job compares the catalog with that evidence and prints capability
gaps from Studio mappings and the Playbook's named tool claims.

For a new tool, add an observable behavior assertion under `expect.calls`
in its scenario. For Studio actions outside assistant runs, use
`expect.operationReceipts` to assert the recorded tool name and terminal
state, including the output on completion. Once an existing exception is
covered, remove its line in `tool-coverage/allowlist.json`. The CI job compares
this file with the base revision so no exception can be added after bootstrap. Unavailable catalog
entries are reported separately and do not count as executable.
