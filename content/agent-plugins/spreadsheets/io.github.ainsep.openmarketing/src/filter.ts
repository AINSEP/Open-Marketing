import { findColumn, takeRows, type Frame } from "./frame.js";
import type { Cell, Result } from "./types.js";
import { fail } from "./types.js";

const comparisons = ["eq", "ne", "gt", "gte", "lt", "lte", "in", "notin", "contains", "isnull", "notnull"] as const;
type Comparison = (typeof comparisons)[number];

function typed(required: { type: string; value: unknown }): Cell {
  const { type, value } = required;
  if (type === "number" && typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  if (type === "text" && typeof value === "number") return String(value);
  return typeof value === "string" || typeof value === "number" ? value : null;
}

function compare(required: { op: Comparison; cell: Cell; value: Cell | Cell[] }): boolean {
  const { op, cell, value } = required;
  if (op === "isnull") return cell === null;
  if (op === "notnull") return cell !== null;
  if (Array.isArray(value)) return (cell !== null && value.includes(cell)) === (op === "in");
  if (op === "eq") return cell === value;
  if (op === "ne") return cell !== value;
  if (cell === null || value === null) return false;
  if (op === "contains") return String(cell).toLowerCase().includes(String(value).toLowerCase());
  if (op === "gt") return cell > value;
  if (op === "gte") return cell >= value;
  return op === "lt" ? cell < value : cell <= value;
}

function condition(required: { frame: Frame; item: unknown }): Result<(index: number) => boolean> {
  const item = required.item as Record<string, unknown> | null;
  if (!item || typeof item !== "object") return fail({ code: "bad_filter", message: "Each filter is {\"column\": name, \"op\": ..., \"value\": ...}." });
  const column = findColumn({ frame: required.frame, name: item.column });
  if (!column.ok) return column;
  const op = item.op as Comparison;
  if (!comparisons.includes(op)) return fail({ code: "bad_filter", message: "Filter op must be one of " + comparisons.join(", ") + "." });
  const listOp = op === "in" || op === "notin";
  if (listOp && !Array.isArray(item.value)) return fail({ code: "bad_filter", message: "Filter op " + op + " needs \"value\" to be a list." });
  if (!listOp && op !== "isnull" && op !== "notnull" && (item.value === undefined || Array.isArray(item.value))) return fail({ code: "bad_filter", message: "Filter op " + op + " needs a single \"value\"." });
  const raw = Array.isArray(item.value) ? (item.value as unknown[]).slice(0, 200).map(value => typed({ type: column.value.type, value })) : typed({ type: column.value.type, value: item.value });
  const cells = required.frame.data[column.value.id]!;
  return { ok: true, value: index => compare({ op, cell: cells[index] ?? null, value: raw }) };
}

/** Keep rows where every condition holds (AND). */
export function filterStep(required: { frame: Frame; conditions: unknown }): Result<Frame> {
  if (!Array.isArray(required.conditions) || required.conditions.length === 0 || required.conditions.length > 20)
    return fail({ code: "bad_filter", message: "\"filter\" must be a list of 1 to 20 conditions." });
  const tests: ((index: number) => boolean)[] = [];
  for (const item of required.conditions) {
    const test = condition({ frame: required.frame, item });
    if (!test.ok) return test;
    tests.push(test.value);
  }
  const indices: number[] = [];
  for (let i = 0; i < required.frame.rowCount; i++) if (tests.every(test => test(i))) indices.push(i);
  return { ok: true, value: takeRows({ frame: required.frame, indices }) };
}
