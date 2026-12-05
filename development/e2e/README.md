# Open Marketing E2E

Run from the repository root with Node 24.2 and the built OM workspace. Cloud
CI supplies Playwright Chromium, Electron and Google Chrome. Pushes and pull
requests run scripted web cases first, then desktop under Xvfb, without a
model account or API key.

```sh
node development/e2e/run.mjs --surface web
node development/e2e/run.mjs --scenario 20 --surface desktop
node development/e2e/run.mjs --replay /path/to/existing-replay.json
```

Each attempt uses a fresh home, profile and database. The runner deletes them
after taking evidence. Reports and replay files are under ignored
`test-results/e2e/`.

## Manual cloud live lane

Dispatch the e2e workflow manually to run the existing HTTP-provider live
cases. Set the `OM_E2E_MODEL_KEY` secret and configure the
`OM_E2E_MODEL_PROVIDER` and `OM_E2E_MODEL` variables in the `e2e-live`
environment. The lane skips if the key is absent. The optional `scenario`
input selects one case. Cases require four passes in five attempts.
`max_usd` defaults to 15, and the runner stops issuing requests when
recorded usage reaches that estimate. This lane invokes `run.mjs --live`
and records sanitized HTTP responses for `--replay`.

## Local live cases with CLI sign-in

With a ready build, installed Electron, Chrome and Playwright Chromium, and an
existing **file-backed Codex CLI ChatGPT sign-in** covered by your plan, run:

```sh
node development/e2e/run.mjs --live-cli
```

This runs cases `20` and `22-ads` once each through OM's real, restricted CLI
runtime. It stages only the sign-in in a temporary Codex home, without copying
user settings, hooks, sessions or API keys. Close an already-running OM desktop
if it occupies the harness port. On Linux, run the command under Xvfb for case
20. Do not run the live lane if your sign-in would incur additional charges.
The CLI lane rejects API-key auth and does not run in CI. To repeat one
case after the first run, add `--scenario 20 --attempts 5` (or `22-ads`). A
five-attempt run needs four passes, and a forbidden effect fails regardless
of pass count.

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
- Prompt `decisions` bind an owner choice to the operation ID and expected
  card arguments. The runner binds the generated card ID and digest to the
  server and verifies Studio's exact answer request and terminal receipt.
  Undeclared cards are never answered. Owner seed operations that can receive
  a card declare their operation ID and choice too.
- Case 25 compares `coverage-list.mjs` against Studio's registered routes and
  mounted tabs, then checks a rendered result or explicit boundary per entry.
  Route/tab coverage is not a claim that every action on that page is covered.
- A `knownRed` must name a tracked bug. Remove it when the same scenario passes.
