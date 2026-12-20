# Run one Open Marketing AI batch in Codex Cloud

Inputs are the full commit SHA, the ordered comma-separated case IDs, and the case count (15–30, default 20). Use each case ID once. The environment starts on `main`.

1. Fetch the requested SHA from `origin`, verify that `FETCH_HEAD` matches it and check it out detached. Export `OM_TRACE_COMMIT` to that SHA. Source `development/e2e/codex-cloud/setup.sh` from the checkout root. Use headless Chromium unless the task requires a headed view.
2. Check the pinned Jini runtime and its documented driver interface. The batch requires a published Jini version with the `external-driver` runtime, the `jini-driver` CLI, and OM's runtime selection wiring. If any is absent, report the task as blocked before starting the batch.
3. Set `JINI_EXTERNAL_DRIVER=1` and start one `jini-driver` using the published interface. Use loopback and one fresh private token for the run. Keep it out of command output and evidence. Keep the driver running across cases.
4. Start the runner in the background with the same driver configuration and substitute the supplied case count and case IDs in the command below. Answer each Studio model turn through `jini-driver`. Keep the conversation across turns within a case and start with fresh conversation context for each new case. Send tool requests through OM's ToolExecutor and follow the runner's approval flow. Use fixture data only.

```sh
JINI_EXTERNAL_DRIVER=1 node development/e2e/run.mjs --surface web --batch "$CASE_COUNT" --cases "$CASE_IDS"
```

5. Wait for the runner, stop the driver and report the revision, runner exit status and a row for every named case. Include pass or fail, any `reset-relaunch` marker and evidence paths under `test-results/e2e/`. If a case could not run, report it as blocked with the reason. Link `report.md` and the available case evidence and traces.

Keep the checkout's app code untouched. Use the runner's recorded results as the source for the report.
