import { aggregateStep } from "./aggregate.js";
import { deriveStep } from "./derive.js";
import { filterStep } from "./filter.js";
import { frameOf, frameRows, type Frame } from "./frame.js";
import type { LoadedTable } from "./loaded-table.js";
import { limitStep, orderbyStep, pivotStep, selectStep } from "./shape.js";
import type { Result, Row } from "./types.js";
import { fail } from "./types.js";

const stepNames = ["filter", "derive", "aggregate", "orderby", "limit", "select", "pivot"] as const;
const maxSteps = 12;
export interface QueryOutput { columns: string[]; rows: Row[]; rowCount: number; truncated: boolean }

const runners: Record<string, (required: { frame: Frame; value: unknown }) => Result<Frame>> = {
  filter: ({ frame, value }) => filterStep({ frame, conditions: value }),
  derive: ({ frame, value }) => deriveStep({ frame, items: value }),
  aggregate: ({ frame, value }) => aggregateStep({ frame, spec: value }),
  orderby: ({ frame, value }) => orderbyStep({ frame, keys: value }),
  limit: ({ frame, value }) => limitStep({ frame, count: value }),
  select: ({ frame, value }) => selectStep({ frame, names: value }),
  pivot: ({ frame, value }) => pivotStep({ frame, spec: value }),
};

function runStep(required: { frame: Frame; step: unknown; position: number }): Result<Frame> {
  const step = required.step as Record<string, unknown> | null;
  const keys = step && typeof step === "object" && !Array.isArray(step) ? Object.keys(step) : [];
  if (keys.length !== 1 || !stepNames.includes(keys[0] as (typeof stepNames)[number]))
    return fail({ code: "bad_step", message: "Step " + (required.position + 1) + " must have exactly one key, one of: " + stepNames.join(", ") + "." });
  return runners[keys[0]!]!({ frame: required.frame, value: step![keys[0]!] });
}

/** Run a recipe: an ordered list of single-key steps applied to a copy of the table. The stored table is never changed.
 * @complexity O(steps x rows), bounded by the load limits.
 * @example runQuery({ loaded, steps: [{ aggregate: { by: ["channel"], measures: [{ name: "spend", op: "sum", column: "cost" }] } }], resultRows: 200 })
 */
export function runQuery(required: { loaded: LoadedTable; steps: unknown; resultRows: number }): Result<QueryOutput> {
  if (!Array.isArray(required.steps) || required.steps.length > maxSteps)
    return fail({ code: "bad_steps", message: "\"steps\" must be a list of up to " + maxSteps + " steps." });
  let frame = frameOf({ loaded: required.loaded });
  for (const [position, step] of required.steps.entries()) {
    const next = runStep({ frame, step, position });
    if (!next.ok) return { ok: false, code: next.code, message: "Step " + (position + 1) + ": " + next.message };
    frame = next.value;
  }
  const rows = frameRows({ frame, maxRows: required.resultRows });
  return { ok: true, value: { columns: frame.columns.map(column => column.name), rows, rowCount: frame.rowCount, truncated: frame.rowCount > rows.length } };
}
