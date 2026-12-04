# Open Marketing E2E

Run from the repository root in cloud CI with Node 24.2 and the built OM workspace.
CI installs the pinned Playwright browser and supplies Electron and Google Chrome.
The deterministic workflow runs web first, then desktop under Xvfb.

```sh
node development/e2e/run.mjs
node development/e2e/run.mjs --scenario 16 --surface web
node development/e2e/run.mjs --live
node development/e2e/run.mjs --replay test-results/e2e/ci/04-web/1/replay.json
```

Each attempt starts with a fresh home, profile, and database. The harness deletes them
after reading the evidence. Reports and replay files are under ignored `test-results/e2e/`.
On Linux use Xvfb when the selected scenarios include Electron or installed Chrome.

Dispatch the e2e workflow to run live cases. Set `OM_E2E_MODEL_KEY` in the `e2e-live`
environment and configure `OM_E2E_MODEL_PROVIDER` and `OM_E2E_MODEL` there.
Live cases require four passes in five attempts. `max_usd` defaults to 15. The
runner stops issuing requests once the recorded usage estimate reaches the ceiling.

To add a scenario, copy a JSON file in `scenarios/` and give it a unique two-digit
`id` and a one-line `why`. Set its `surfaces` and set `live` to its live surface
or `false`. Put owner setup in `seed`, UI and chat interactions in `steps`, and
scripted provider responses in `modelTurns`. Use `expect` for tool receipts,
approval counts, visible UI and read-only database projections.
Use `{{fixture}}` for the loopback URL and `{{result.tool.path}}` for a prior tool result.
Set `knownRed` to the tracked bug only while that scenario is expected to fail.
The report says “now fixed: remove knownRed” when it passes.
