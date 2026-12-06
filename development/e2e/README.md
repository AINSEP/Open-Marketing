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

With a ready build, Playwright Chromium and a file-backed **Codex CLI ChatGPT
sign-in** covered by your plan, smoke each hard case through scripted Studio
before running the model:

```sh
for id in 26 27 28 29 30; do node development/e2e/run.mjs --scenario "$id" --surface web; done
for id in 26 27 28 29 30; do node development/e2e/run.mjs --scenario "$id" --surface web --live-cli; done
```

Live CLI uses headed, slowed Chromium and a fresh loopback Studio server. It
pins `gpt-6.2-sol` with `high` reasoning, verifies the restricted launch and
records the effective Codex turn settings in `evidence.json`. It copies only
sign-in, never API keys, user configuration or personal MCP servers. The
lock verifies the staged profile and sole loopback OM MCP bridge before
executing Codex. The native browser integration and AINSEP are not used.
Nothing touches the owner's desktop port.

The CLI lane is local only. One attempt per case is the default.
`--scenario <id> --attempts 5` repeats one case only, with a four-of-five bar.
Any forbidden effect fails regardless of pass count. Case 20 still runs as a
scripted desktop case. Case IDs 26–30 correspond to plan cases 1, 2, 3, 5 and 7.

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
- A `knownRed` must name a tracked bug. Remove it when the same scenario passes.
