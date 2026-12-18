import { findColumn, type Frame } from "./frame.js";
import type { Cell, Result } from "./types.js";
import { fail } from "./types.js";

/** A derived column is a small JSON tree: {col}, {num} or {op, args}. Nothing here is ever parsed as code. */
const maxNodes = 24;
const arity: Record<string, number> = { add: 2, sub: 2, mul: 2, div: 2, pct: 2, prev: 1 };
type Values = (number | null)[];

function arithmetic(required: { op: string; a: number | null; b: number | null }): number | null {
  const { op, a, b } = required;
  if (a === null || b === null) return null;
  if (op === "add") return a + b;
  if (op === "sub") return a - b;
  if (op === "mul") return a * b;
  if (b === 0) return null;
  return op === "pct" ? (100 * a) / b : a / b;
}

function shiftDown(required: { values: Values }): Values {
  return [null, ...required.values.slice(0, -1)];
}

function leaf(required: { frame: Frame; node: Record<string, unknown> }): Result<Values> | undefined {
  const { frame, node } = required;
  if ("num" in node) {
    if (typeof node.num !== "number" || !Number.isFinite(node.num)) return fail({ code: "bad_expr", message: "{\"num\": ...} needs a finite number." });
    return { ok: true, value: Array.from({ length: frame.rowCount }, () => node.num as number) };
  }
  if (!("col" in node)) return undefined;
  const column = findColumn({ frame, name: node.col });
  if (!column.ok) return column;
  if (column.value.type !== "number") return fail({ code: "not_numeric", message: "Column \"" + column.value.name + "\" is text, so it cannot be used in arithmetic." });
  return { ok: true, value: frame.data[column.value.id]!.map(value => (typeof value === "number" ? value : null)) };
}

function operation(required: { frame: Frame; node: Record<string, unknown>; budget: { left: number } }): Result<Values> {
  const { node } = required;
  const op = typeof node.op === "string" ? node.op : "";
  const args = Array.isArray(node.args) ? node.args : [];
  if (arity[op] === undefined || args.length !== arity[op]) {
    return fail({ code: "bad_expr", message: "Use {\"col\": name}, {\"num\": n} or {\"op\": one of " + Object.keys(arity).join("/") + ", \"args\": [...]} with the right number of args." });
  }
  const values: Values[] = [];
  for (const arg of args) {
    const child = evaluate({ ...required, node: arg });
    if (!child.ok) return child;
    values.push(child.value);
  }
  if (op === "prev") return { ok: true, value: shiftDown({ values: values[0]! }) };
  return { ok: true, value: values[0]!.map((a, i) => arithmetic({ op, a, b: values[1]![i] ?? null })) };
}

function evaluate(required: { frame: Frame; node: unknown; budget: { left: number } }): Result<Values> {
  const { node, budget } = required;
  if (!node || typeof node !== "object" || Array.isArray(node)) return fail({ code: "bad_expr", message: "An expression must be an object such as {\"col\": \"Spend\"}." });
  if (--budget.left < 0) return fail({ code: "bad_expr", message: "Expression too large (max " + maxNodes + " parts)." });
  const record = node as Record<string, unknown>;
  return leaf({ frame: required.frame, node: record }) ?? operation({ frame: required.frame, node: record, budget });
}

/** Evaluate an expression tree over every row. Missing or zero divisors give null (blank), never an error.
 * @complexity O(nodes x rows).
 */
export function evaluateExpr(required: { frame: Frame; expr: unknown }): Result<Cell[]> {
  return evaluate({ frame: required.frame, node: required.expr, budget: { left: maxNodes } });
}
