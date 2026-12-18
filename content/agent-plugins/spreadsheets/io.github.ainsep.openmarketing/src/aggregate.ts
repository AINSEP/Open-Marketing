import * as aq from "arquero";
import { findColumn, newId, type Frame } from "./frame.js";
import type { ColumnInfo } from "./loaded-table.js";
import type { Cell, Result } from "./types.js";
import { fail } from "./types.js";

/** Allowlisted measures. Arquero expressions are built only from these tokens and internal column ids (c0, n3), never from user text. */
const measureOps = { sum: "sum", mean: "mean", median: "median", min: "min", max: "max", distinct: "distinct", count: "count" } as const;
type MeasureOp = keyof typeof measureOps;
const numericOnly = new Set<string>(["sum", "mean", "median"]);

interface Measure { name: string; op: MeasureOp; source?: ColumnInfo; id: string }

function measureOf(required: { frame: Frame; item: unknown; taken: Set<string> }): Result<Measure> {
  const item = required.item as Record<string, unknown> | null;
  const op = item?.op as MeasureOp;
  if (!item || typeof item.name !== "string" || item.name === "" || !Object.hasOwn(measureOps, op))
    return fail({ code: "bad_measure", message: "Each measure is {\"name\": \"total\", \"op\": " + Object.keys(measureOps).join("|") + ", \"column\": ...} (count needs no column)." });
  if (required.taken.has(item.name)) return fail({ code: "bad_measure", message: "Two outputs are named \"" + item.name + "\"." });
  required.taken.add(item.name);
  if (op === "count") return { ok: true, value: { name: item.name, op, id: newId({ frame: required.frame }) } };
  const column = findColumn({ frame: required.frame, name: item.column });
  if (!column.ok) return column;
  if (numericOnly.has(op) && column.value.type !== "number") return fail({ code: "not_numeric", message: op + " needs a number column, but \"" + column.value.name + "\" is text." });
  return { ok: true, value: { name: item.name, op, source: column.value, id: newId({ frame: required.frame }) } };
}

function expression(required: { measure: Measure }): string {
  const { measure } = required;
  return measure.op === "count" ? "d => op.count()" : "d => op." + measureOps[measure.op] + "(d." + measure.source!.id + ")";
}

function groupKeys(required: { frame: Frame; by: unknown }): Result<ColumnInfo[]> {
  if (required.by === undefined) return { ok: true, value: [] };
  if (!Array.isArray(required.by) || required.by.length > 6) return fail({ code: "bad_group", message: "\"by\" must be a list of up to 6 column names." });
  const keys: ColumnInfo[] = [];
  for (const name of required.by) {
    const column = findColumn({ frame: required.frame, name });
    if (!column.ok) return column;
    keys.push(column.value);
  }
  return { ok: true, value: keys };
}

function run(required: { frame: Frame; keys: ColumnInfo[]; measures: Measure[] }): Frame {
  const { frame, keys, measures } = required;
  const needed = [...keys.map(key => key.id), ...measures.filter(m => m.source).map(m => m.source!.id)];
  const columns = needed.length ? needed : [Object.keys(frame.data)[0]!];
  const table = aq.table(Object.fromEntries([...new Set(columns)].map(id => [id, frame.data[id]!])));
  const grouped = keys.length ? table.groupby(...keys.map(key => key.id)) : table;
  const spec = Object.fromEntries(measures.map(measure => [measure.id, expression({ measure })]));
  const out = grouped.rollup(spec);
  const data: Record<string, Cell[]> = {};
  for (const id of [...keys.map(key => key.id), ...measures.map(m => m.id)]) data[id] = (out.array(id) as (Cell | undefined)[] | undefined)?.map(value => value ?? null) ?? [null];
  const infos: ColumnInfo[] = [...keys, ...measures.map(m => ({ name: m.name, id: m.id, type: (m.op === "min" || m.op === "max") && m.source?.type === "text" ? "text" as const : "number" as const }))];
  return { columns: infos, data, rowCount: out.numRows(), nextId: frame.nextId };
}

/** Group rows by the "by" columns (none = whole table) and compute measures per group.
 * @complexity O(rows) in Arquero's grouped rollup.
 */
export function aggregateStep(required: { frame: Frame; spec: unknown }): Result<Frame> {
  const spec = required.spec as { by?: unknown; measures?: unknown } | null;
  if (!spec || !Array.isArray(spec.measures) || spec.measures.length === 0 || spec.measures.length > 20)
    return fail({ code: "bad_group", message: "\"aggregate\" needs {\"by\": [columns], \"measures\": [1 to 20 measures]}." });
  const keys = groupKeys({ frame: required.frame, by: spec.by });
  if (!keys.ok) return keys;
  const taken = new Set(keys.value.map(key => key.name));
  const measures: Measure[] = [];
  for (const item of spec.measures) {
    const measure = measureOf({ frame: required.frame, item, taken });
    if (!measure.ok) return measure;
    measures.push(measure.value);
  }
  return { ok: true, value: run({ frame: required.frame, keys: keys.value, measures }) };
}
