import { findColumn, newId, takeRows, type Frame } from "./frame.js";
import type { ColumnInfo } from "./loaded-table.js";
import type { Cell, Result } from "./types.js";
import { fail } from "./types.js";

function compareCells(required: { a: Cell; b: Cell }): number {
  const { a, b } = required;
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b));
}

/** Stable sort by one or more columns; blanks sort last in either direction. */
export function orderbyStep(required: { frame: Frame; keys: unknown }): Result<Frame> {
  const { frame } = required;
  if (!Array.isArray(required.keys) || required.keys.length === 0 || required.keys.length > 6)
    return fail({ code: "bad_order", message: "\"orderby\" must be a list like [{\"column\": \"Revenue\", \"desc\": true}]." });
  const sorts: { cells: Cell[]; sign: number }[] = [];
  for (const raw of required.keys) {
    const key = (typeof raw === "string" ? { column: raw } : raw) as { column?: unknown; desc?: unknown };
    const column = findColumn({ frame, name: key?.column });
    if (!column.ok) return column;
    sorts.push({ cells: frame.data[column.value.id]!, sign: key.desc === true ? -1 : 1 });
  }
  const indices = Array.from({ length: frame.rowCount }, (_, i) => i);
  indices.sort((x, y) => {
    for (const { cells, sign } of sorts) {
      const a = cells[x] ?? null; const b = cells[y] ?? null;
      const nulls = (a === null ? 1 : 0) - (b === null ? 1 : 0);
      const result = nulls !== 0 ? nulls : sign * compareCells({ a, b });
      if (result !== 0) return result;
    }
    return x - y;
  });
  return { ok: true, value: takeRows({ frame, indices }) };
}

export function limitStep(required: { frame: Frame; count: unknown }): Result<Frame> {
  const count = required.count;
  if (typeof count !== "number" || !Number.isInteger(count) || count < 0) return fail({ code: "bad_limit", message: "\"limit\" must be a whole number such as 10." });
  return { ok: true, value: takeRows({ frame: required.frame, indices: Array.from({ length: Math.min(count, required.frame.rowCount) }, (_, i) => i) }) };
}

/** Keep and order only the named columns. */
export function selectStep(required: { frame: Frame; names: unknown }): Result<Frame> {
  if (!Array.isArray(required.names) || required.names.length === 0) return fail({ code: "bad_select", message: "\"select\" must be a list of column names." });
  const columns: ColumnInfo[] = [];
  for (const name of required.names) {
    const column = findColumn({ frame: required.frame, name });
    if (!column.ok) return column;
    columns.push(column.value);
  }
  return { ok: true, value: { ...required.frame, columns } };
}

const pivotMaxColumns = 30;

/** Spread the distinct values of one column into new columns. Duplicate cells are added up. Run after aggregate. */
export function pivotStep(required: { frame: Frame; spec: unknown }): Result<Frame> {
  const { frame } = required;
  const spec = required.spec as { index?: unknown; columns?: unknown; value?: unknown } | null;
  const across = findColumn({ frame, name: spec?.columns });
  const value = findColumn({ frame, name: spec?.value });
  if (!across.ok) return across;
  if (!value.ok) return value;
  if (value.value.type !== "number" || !Array.isArray(spec?.index)) return fail({ code: "bad_pivot", message: "\"pivot\" needs {\"index\": [columns], \"columns\": column, \"value\": number column}." });
  const index: ColumnInfo[] = [];
  for (const name of spec.index as unknown[]) {
    const column = findColumn({ frame, name });
    if (!column.ok) return column;
    index.push(column.value);
  }
  return buildPivot({ frame, index, across: across.value, value: value.value });
}

function buildPivot(required: { frame: Frame; index: ColumnInfo[]; across: ColumnInfo; value: ColumnInfo }): Result<Frame> {
  const { frame, index, across, value } = required;
  const labels = [...new Set(frame.data[across.id]!.map(cell => String(cell ?? "(blank)")))];
  if (labels.length > pivotMaxColumns) return fail({ code: "bad_pivot", message: "Pivot would create " + labels.length + " columns (max " + pivotMaxColumns + "). Filter first." });
  const rows = new Map<string, { keys: Cell[]; sums: Map<string, number> }>();
  for (let i = 0; i < frame.rowCount; i++) {
    const keys = index.map(column => frame.data[column.id]![i] ?? null);
    const slot = rows.get(JSON.stringify(keys)) ?? { keys, sums: new Map() };
    const label = String(frame.data[across.id]![i] ?? "(blank)");
    const cell = frame.data[value.id]![i];
    if (typeof cell === "number") slot.sums.set(label, (slot.sums.get(label) ?? 0) + cell);
    rows.set(JSON.stringify(keys), slot);
  }
  const out: Frame = { columns: [...index], data: {}, rowCount: rows.size, nextId: frame.nextId };
  index.forEach((column, at) => { out.data[column.id] = [...rows.values()].map(slot => slot.keys[at] ?? null); });
  for (const label of labels) {
    const id = newId({ frame: out });
    out.columns.push({ name: label, id, type: "number" });
    out.data[id] = [...rows.values()].map(slot => slot.sums.get(label) ?? null);
  }
  return { ok: true, value: out };
}
