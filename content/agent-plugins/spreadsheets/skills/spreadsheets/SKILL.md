---
name: spreadsheets
description: Analyze an attached CSV or TSV file (totals, group by, percentages, conversion rate, lift, top N, week over week) with the spreadsheet tools, then chart the result.
---

Use this when the owner attaches a CSV or TSV and asks a question about its numbers. Never add up numbers yourself and never guess. Load the file, look at it, ask the tools, then report what they returned.

Excel files (.xlsx) are not supported here: ask the owner to save the sheet as CSV.

## The three tools

1. `om_spreadsheet_load` with `attachmentName` (the file name in chat) or `attachmentId`. Optional `table` gives it a short name such as `sales`. Loading again with the same name replaces the table. Tables stay in memory until the server restarts.
2. `om_spreadsheet_describe` shows the real column names and types, 5 sample rows, and min, max, average or most common values per column. Always read it before querying. Use the column names exactly as shown.
3. `om_spreadsheet_query` takes `steps`, a list. Each step is an object with exactly one key. Steps run in order, each on the previous result. The loaded table is never changed. At most 200 rows come back; `truncated: true` means there were more, so add `orderby` and `limit`.

If you get `{ok:false}` read its message, fix the recipe and retry. Messages name the bad column or step.

## Steps

| Step | Shape | Meaning |
|---|---|---|
| `filter` | `[{"column":"channel","op":"eq","value":"search"}]` | Keep rows where all conditions hold. `op`: eq, ne, gt, gte, lt, lte, in, notin (value is a list), contains (text), isnull, notnull (no value). |
| `derive` | `[{"name":"roas","expr":{...}}]` | Add columns. See expressions below. |
| `aggregate` | `{"by":["channel"],"measures":[{"name":"spend","op":"sum","column":"spend"}]}` | Group and summarize. Leave `by` out for one total row. Measure `op`: sum, mean, median, min, max, distinct, count. `count` needs no `column`. sum, mean and median need a number column. |
| `orderby` | `[{"column":"spend","desc":true}]` | Sort. |
| `limit` | `10` | Keep the first rows. |
| `select` | `["channel","spend"]` | Keep and order columns. |
| `pivot` | `{"index":["date"],"columns":"channel","value":"spend"}` | Spread one column into many (max 30 values). Use after `aggregate`. |

Expressions are small JSON trees, never text formulas:
- `{"col":"revenue"}` a number column, `{"num":100}` a constant
- `{"op":"add"|"sub"|"mul"|"div","args":[a,b]}`
- `{"op":"pct","args":[a,b]}` is 100 x a / b
- `{"op":"prev","args":[a]}` is the value from the row above (use after `orderby`)
- Dividing by zero or a blank gives a blank (null), not an error.

Other derive items:
- Dates: `{"name":"week","fn":"week_start","column":"date"}`. `fn` is year, month, day or week_start (Monday). Dates must look like 2026-03-31 or 3/31/2026.
- Compare with one row: `{"name":"control_pct","fn":"baseline","value":"conv_pct","where":{"column":"segment","equals":"No E-Mail"}}` copies that row's value into every row.

## Recipes

Spend and revenue by channel, best first, with return on ad spend:
```json
{"steps":[
 {"aggregate":{"by":["channel"],"measures":[{"name":"spend","op":"sum","column":"spend"},{"name":"revenue","op":"sum","column":"revenue"}]}},
 {"derive":[{"name":"roas","expr":{"op":"div","args":[{"col":"revenue"},{"col":"spend"}]}}]},
 {"orderby":[{"column":"revenue","desc":true}]}]}
```

Conversion rate by segment. When the conversion column is 0 or 1, its mean is the rate:
```json
{"steps":[
 {"aggregate":{"by":["segment"],"measures":[{"name":"customers","op":"count"},{"name":"conversions","op":"sum","column":"conversion"},{"name":"rate","op":"mean","column":"conversion"}]}},
 {"derive":[{"name":"rate_pct","expr":{"op":"mul","args":[{"col":"rate"},{"num":100}]}}]}]}
```
If the column is text such as yes/no, run the same `aggregate` with `count` after a `filter` on `"op":"eq"` for the yes value, and compare it with the plain count per group. State both counts.

Lift of treatment against control (Hillstrom email test: segments `Mens E-Mail`, `Womens E-Mail`, `No E-Mail`; `visit` and `conversion` are 0 or 1; `spend` is dollars). Lift is the gap between a group's rate and the control group's rate:
```json
{"steps":[
 {"aggregate":{"by":["segment"],"measures":[{"name":"customers","op":"count"},{"name":"conv","op":"mean","column":"conversion"},{"name":"visit","op":"mean","column":"visit"},{"name":"spend_per_customer","op":"mean","column":"spend"}]}},
 {"derive":[{"name":"conv_pct","expr":{"op":"mul","args":[{"col":"conv"},{"num":100}]}},{"name":"control_pct","fn":"baseline","value":"conv_pct","where":{"column":"segment","equals":"No E-Mail"}}]},
 {"derive":[{"name":"lift_points","expr":{"op":"sub","args":[{"col":"conv_pct"},{"col":"control_pct"}]}},{"name":"lift_relative_pct","expr":{"op":"pct","args":[{"op":"sub","args":[{"col":"conv_pct"},{"col":"control_pct"}]},{"col":"control_pct"}]}}]},
 {"select":["segment","customers","conv_pct","lift_points","lift_relative_pct","spend_per_customer"]}]}
```
Say lift in plain words: "Men's email converted at 1.25%, 0.68 points above the 0.57% control, about 119% more." Mention the customer counts. A small group makes the lift unreliable; this tool does not test significance, so do not call a result "significant".

Top N, for example the 10 biggest campaigns by spend:
```json
{"steps":[
 {"aggregate":{"by":["campaign"],"measures":[{"name":"spend","op":"sum","column":"spend"}]}},
 {"orderby":[{"column":"spend","desc":true}]},{"limit":10}]}
```

Week over week change in revenue:
```json
{"steps":[
 {"derive":[{"name":"week","fn":"week_start","column":"date"}]},
 {"aggregate":{"by":["week"],"measures":[{"name":"revenue","op":"sum","column":"revenue"}]}},
 {"orderby":[{"column":"week"}]},
 {"derive":[{"name":"change_pct","expr":{"op":"mul","args":[{"num":100},{"op":"div","args":[{"op":"sub","args":[{"col":"revenue"},{"op":"prev","args":[{"col":"revenue"}]}]},{"op":"prev","args":[{"col":"revenue"}]}]}]}}]}]}
```
The first week has a blank change because nothing comes before it. Say so. A last week that is only partly in the file will look like a drop; check the dates before saying revenue fell.

Only some rows, then a share: filter first (`{"filter":[{"column":"country","op":"eq","value":"US"}]}`), then aggregate. Share of total: aggregate with no `by` to get the total, read it, then use it as `{"num":total}` in a `pct` expression on the grouped result.

## Rules for answering

- Report numbers exactly as returned. Round for speaking only (two decimals for percentages, whole dollars for large money). State the unit and the file name.
- Blank cells are skipped by sum, mean, min and max. If `describe` shows many blanks in a column you use, say so.
- Row counts and the `truncated` flag tell you if the answer covers everything. Do not describe a truncated list as complete.
- Do not promise tests, forecasts, regressions or joins; there are none. Say what the tools can do.

## Showing a chart

Do not build a new chart path. Take `columns` and `rows` from the query result and pass them to the existing `assistant_render_ui` tool, as the om-playbook skill describes: call `search_components` and `describe_component` for the exact chart and table props, send a flat `components` array with one `root`, and read the returned renderer. Use one category column (for example `channel` or `week`) and one or two measure columns per chart; use `kind: "table"` for the matching detail. To change a chart already shown, pass its `target` surfaceId (see `assistant_chart_surface`). Label units and say the data came from the owner's file.
