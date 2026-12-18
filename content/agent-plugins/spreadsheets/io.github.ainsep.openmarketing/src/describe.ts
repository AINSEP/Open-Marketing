import type { LoadedTable } from "./loaded-table.js";
import type { Cell, Row } from "./types.js";

export interface ColumnSummary { name: string; type: "number" | "text"; filled: number; blank: number; distinct: number; min?: number; max?: number; mean?: number; top?: { value: string; count: number }[] }
export interface Description { table: string; rowCount: number; columns: ColumnSummary[]; sample: Row[] }

function numberSummary(required: { cells: Cell[] }) {
  let min = Infinity; let max = -Infinity; let sum = 0; let n = 0;
  for (const cell of required.cells) {
    if (typeof cell !== "number") continue;
    min = Math.min(min, cell); max = Math.max(max, cell); sum += cell; n++;
  }
  return n ? { min, max, mean: Number((sum / n).toPrecision(8)) } : {};
}

function topValues(required: { cells: Cell[] }) {
  const counts = new Map<string, number>();
  for (const cell of required.cells) if (cell !== null) counts.set(String(cell), (counts.get(String(cell)) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([value, count]) => ({ value: value.slice(0, 80), count }));
}

/** Column names, types, fill, distinct counts, number ranges or top values, plus the first five rows.
 * @complexity O(rows x columns).
 */
export function describeTable(required: { loaded: LoadedTable }): Description {
  const { loaded } = required;
  const columns = loaded.columns.map(column => {
    const cells = loaded.table.array(column.id) as Cell[];
    const filled = cells.filter(cell => cell !== null).length;
    const summary: ColumnSummary = { name: column.name, type: column.type, filled, blank: cells.length - filled, distinct: new Set(cells.filter(cell => cell !== null)).size };
    return column.type === "number" ? { ...summary, ...numberSummary({ cells }) } : { ...summary, top: topValues({ cells }) };
  });
  const sample: Row[] = [];
  for (let i = 0; i < Math.min(5, loaded.rowCount); i++) {
    const row: Row = {};
    for (const column of loaded.columns) row[column.name] = (loaded.table.array(column.id) as Cell[])[i] ?? null;
    sample.push(row);
  }
  return { table: loaded.name, rowCount: loaded.rowCount, columns, sample };
}
