# Fix 9 cloud rehearsals

Build Studio, Server, Agent, Desktop and the bundled plugins first, as in
the [E2E README](../README.md). Use a fresh test profile on each surface.

```sh
node development/e2e/run.mjs --scenario 16-cold --surface web
xvfb-run -a node development/e2e/run.mjs --scenario 16-cold --surface desktop
node --test development/e2e/fix9/fixtures/rehearsal.test.mjs
OM_FIX9_SURFACE=desktop xvfb-run -a node --test --test-name-pattern=SC16 development/e2e/fix9/fixtures/rehearsal.test.mjs
OM_FIX9_HEADED=1 xvfb-run -a node --test development/e2e/fix9/fixtures/rehearsal.test.mjs
```

The SC16 variant holds the agent dispatch and the browser response independently.
It advances the browser clock across the 15-second request deadline and waits
for Studio to poll the original run ID before releasing dispatch. It checks
one local lead effect and reloads the original conversation mid-reply. The
companion server test gates full package reads for 30 fake enabled plugins.

The stall rehearsal drives four completed tool calls, holds the next provider
response, and checks that Studio offers recovery while the original run still
owns its cursor. Only after losing the fixture agent should the same run
become durably interrupted. The CLI process test separately covers a child
exit with open pipes after four completed bridge calls. Neither fixture
establishes the cause or model capability of the original live 05G capture.

The picker 41 variant rejects an inventory probe, clicks Rescan, and feeds
Jini's installed probe the exact `agy models` output for `gemini-4-neon-high`.
It asserts the saved choice and reload without credentials, inference, or
substituting a fallback model.
