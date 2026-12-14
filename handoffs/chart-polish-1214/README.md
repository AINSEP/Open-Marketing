# Weekly spend and clicks in Playground

> Show weekly spend and clicks for the last four weeks with a breakdown table.

The Chromium replays use the same four weekly observations and a 748 px Playground column. The model turns are scripted. The **before** and **separate bars** runs share the same response. The **combined** run uses the recommended two-series reply.

| Theme | Before | Separate bars | Combined |
| --- | --- | --- | --- |
| Light | [Original](before-light.png) | [Updated](bars-light.png) | [Spend and clicks](after-light.png) |
| Dark | [Original](before-dark.png) | [Updated](bars-dark.png) | [Spend and clicks](after-dark.png) |

## Light

![Before in light mode](before-light.png)

![Updated combined chart and table in light mode](after-light.png)

## Dark

![Before in dark mode](before-dark.png)

![Updated combined chart and table in dark mode](after-dark.png)

## Reading the report

The card shows totals for all four rows. The percentage badges compare the last two weeks. Spend grew from $105.75 to $115.27 (+9%) and clicks rose from 1,102 to 1,234 (+12%). The summary assumes chronological weeks. The comparison is omitted for a zero or negative baseline. The report only sums known additive measures. Currency comes from the ISO code in a series label or a single metric’s vertical axis label. Locale and notation follow the spec.

## Reproduce

With the apps built, run these from the repository root. Each replay saves a Playground capture as `weekly.png` in its evidence directory. Set `OM_E2E_DARK_REPORT=1` for dark mode.

```sh
node development/e2e/run.mjs --surface web --scenario 19-polish
node development/e2e/run.mjs --surface web --scenario 19-combo
node development/e2e/run.mjs --surface desktop --scenario 19-polish
node development/e2e/run.mjs --surface desktop --scenario 19-combo
```

The initial browser test in `9189a67f` failed all ten checks on the original implementation. The replays exercise tool activity, the pending provider import, chart text bounds, value labels, column headers, totals and the distance between adjacent cards. The combined replay also checks the marker positions against the spend labels.
