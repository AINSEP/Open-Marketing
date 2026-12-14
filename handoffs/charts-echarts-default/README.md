# ECharts as the Open Marketing default

Studio passes `plugin.echarts` to Jini as its site preference. **Settings → Chart renderer** can override it on the current device. An explicit chart-level provider still takes precedence. Jini tries each eligible provider before showing the data table.

The ECharts artifact adds a donut with a total and value/percent tooltip. The updated Cartesian layout uses compact titles, every category label, rounded bars and stronger lines. Colors, fonts and tooltip styling follow host tokens. The fallback palettes were checked under simulated protanopia, deuteranopia and tritanopia. Each swatch has at least 3:1 contrast on its base surface.

## Screenshots

Chromium rendered each provider in the same 494 px card using the same rows and host tokens. The table views are Jini’s actual fallback.

- [Light comparison with both baseline renderers](light.png)
- [Dark ECharts comparison](dark.png)

## Recharts failure

1. Jini leaves the data table visible when every candidate fails or there are no more candidates for the chart kind. See the published UI `features/charts/browser.js` attempt loop.
2. The shipped Recharts bundle rejects the two-series line and four-series bar before drawing with “Unsupported Recharts chart specification.”
3. Its `supportsRechartsSpec` predicate requires exactly one series. The renderer reads only the first series and wires one value key.
4. The build declares `bar`, `line` and `pie` in the manifest. Kinds alone cannot express those narrower spec constraints.
5. Studio’s descriptor loader supplied only kind admission even though Jini’s `ChartProviderEntry.supports` can express a narrower predicate.

**Root (OM adapter and provider)** — Recharts has a single-series renderer and Studio discarded its admission export. Studio now uses the module predicate and Jini’s existing failover. Imports remain lazy. On first use the resolved module is checked before mount. Later selections can use the registry predicate directly.

The Playground replay also first failed before reaching Studio. Its render tool returned `invalid_input`, the server’s A2UI interpreter rejected `chart.spec`, the static catalog only contained the legacy chart aliases, and OM sourced that catalog from `ALL_MANIFESTS` while the browser used `chartCatalogManifests`. **Root (OM server)** — the two sides did not share Jini’s generic chart manifest. Discovery, validation and live edits now use that published manifest.

## Files

| Scope | Files |
| --- | --- |
| Provider | `content/plugins/charts-echarts/src/{provider.ts,options.ts,styles.css}`, `scripts/build-artifact.mjs`, `tests/provider.test.ts` |
| Generated package | `content/plugins/charts-echarts/0.1.0/{jini.plugin.json,NOTICE,client/provider.js,client/styles.css}` |
| Studio | `apps/studio/src/app/shell/{ChartProviderPicker.tsx,Shell.tsx,settings-i18n.ts}`, `features/chart-providers/{charts.ts,index.ts,site-preference.ts}`, `widgets/om-chat/{A2uiSurface.hooks.ts,OMChatPane.hooks.ts,dock-transcript.hooks.ts}` |
| Server | `apps/server/src/{composition/addons.ts,plugin-host.ts,chart-surfaces.ts,ui-tools.ts}`, `apps/server/tests/{catalog-composition.test.ts,chart-surfaces.test.ts,om-tools.test.ts}` |
| Studio and browser tests | `apps/studio/tests/{browser-tools.test.ts,chart-providers.test.ts,chart-artifact.browser.test.ts}`, `development/e2e/{demo-witness.mjs,hard/demo-chart.mjs,scenarios/c3-chart-provider.json}` |

## Verification and rollout

Baseline tests reproduced missing pie, accidental provider order, ignored admission and a retained pre-pie package on restart. The browser regression exercises the shipped artifact in Chromium. The source suite checks plotted values, invalid inputs and tooltip text. The real boot regression exercises the known same-version replacement and restoration of an owner-disabled chart plugin. The replacement uses Jini’s installer and the exact previously shipped catalog digest. It requires no database schema migration.

The ECharts build used ECharts, zrender and tslib tarballs verified against the existing Jini lock at `cf790998e`, plus the OM checkout’s pinned dependencies. Jini’s released chart ABI and installer covered the required behavior. OM has no standalone chart build importer in its lockfile, so a repeat build needs those same checked packages provisioned.
