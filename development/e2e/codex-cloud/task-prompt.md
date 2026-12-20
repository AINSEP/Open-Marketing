# Run one Open Marketing AI batch in Codex Cloud

Inputs are the full commit SHA, the ordered comma-separated case IDs, and the case count (15–30, default 20). Use each case ID once. The environment starts on `main`.

1. Fetch the requested SHA from `origin`, verify that `FETCH_HEAD` matches it and check it out detached. Export `OM_TRACE_COMMIT` to that SHA. Source `development/e2e/codex-cloud/setup.sh` from the checkout root. Use headless Chromium unless the task requires a headed view.
2. Check the pinned Jini runtime and its documented driver interface. The batch requires a published Jini version with the `external-driver` runtime, the `jini-driver` CLI, and OM's runtime selection wiring. If any is absent, report the task as blocked before starting the batch.
3. Create a fresh private ticket directory outside evidence collection. Export the directory to the batch runner and the CLI under the same user and on the same loopback network. Jini creates, authenticates with, and removes each run ticket. Keep tickets out of logs and evidence.
4. Start the runner in the background with the supplied case count and case IDs.

```sh
export JINI_DRIVER_DIR="$(mktemp -d)"
JINI_EXTERNAL_DRIVER=1 node development/e2e/run.mjs --surface web --batch "$CASE_COUNT" --cases "$CASE_IDS"
```

Use the announced `JINI_DRIVER_RUN_ID` for each Studio run. The helper invokes the installed `jini-driver` and repeats pending reads. Use the step returned by `next` to submit a tool call, then use that submitted step with `result`. Continue with the new step returned by `result`. Send replies through the driver and follow the runner’s Studio approval flow with fixture data.

```sh
node development/e2e/external-driver.mjs next "$RUN_ID"
node development/e2e/external-driver.mjs tool "$RUN_ID" "$STEP" search_tools '{"query":"lookup"}'
node development/e2e/external-driver.mjs result "$RUN_ID" "$STEP"
node development/e2e/external-driver.mjs reply "$RUN_ID" "$NEXT_STEP" 'Here is what I found.'
```

A reply acknowledgement confirms acceptance. Use the runner’s recorded OM run status for the terminal result. Cancel in Studio with Stop. Jini starts a fresh exchange for every Studio run. OM provides saved conversation context within a case, and the batch reset clears it between cases. The exchange has no native image transport.

5. Wait for the runner and report the revision, runner exit status and a row for every named case. Include pass or fail, any `reset-relaunch` marker and evidence paths under `test-results/e2e/`. If a case could not run, report it as blocked with the reason. Link `report.md` and the available case evidence and traces.

Keep the checkout's app code untouched. Use the runner's recorded results as the source for the report.
