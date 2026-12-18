import { evaluateExpr } from "./expr.js";
import { findColumn, newId, type Frame } from "./frame.js";
import type { Cell, Result } from "./types.js";
import { fail } from "./types.js";

const dateFns = ["year", "month", "day", "week_start"] as const;

function parseDate(required: { value: Cell }): Date | null {
  const text = typeof required.value === "string" ? required.value.trim() : "";
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(text);
  const parts = iso ? [Number(iso[1]), Number(iso[2]), Number(iso[3])] : us ? [Number(us[3]), Number(us[1]), Number(us[2])] : undefined;
  if (!parts) return null;
  const date = new Date(Date.UTC(parts[0]!, parts[1]! - 1, parts[2]!));
  return Number.isNaN(date.getTime()) || date.getUTCMonth() !== parts[1]! - 1 ? null : date;
}

function datePart(required: { date: Date; fn: string }): string {
  const { date } = required;
  const pad = (n: number) => String(n).padStart(2, "0");
  const base = new Date(date);
  if (required.fn === "week_start") base.setUTCDate(base.getUTCDate() - ((base.getUTCDay() + 6) % 7));
  const y = String(base.getUTCFullYear());
  if (required.fn === "year") return y;
  if (required.fn === "month") return y + "-" + pad(base.getUTCMonth() + 1);
  return y + "-" + pad(base.getUTCMonth() + 1) + "-" + pad(base.getUTCDate());
}

function dateColumn(required: { frame: Frame; item: Record<string, unknown> }): Result<Cell[]> {
  const column = findColumn({ frame: required.frame, name: required.item.column });
  if (!column.ok) return column;
  const fn = String(required.item.fn);
  return { ok: true, value: required.frame.data[column.value.id]!.map(value => {
    const date = parseDate({ value });
    return date ? datePart({ date, fn }) : null;
  }) };
}

function baseline(required: { frame: Frame; item: Record<string, unknown> }): Result<Cell[]> {
  const { frame, item } = required;
  const value = findColumn({ frame, name: item.value });
  const where = item.where as Record<string, unknown> | undefined;
  const key = findColumn({ frame, name: where?.column });
  if (!value.ok) return value;
  if (!key.ok) return key;
  const keyCells = frame.data[key.value.id]!;
  const at = keyCells.findIndex(cell => cell !== null && String(cell) === String(where?.equals));
  if (at < 0) return fail({ code: "no_baseline", message: "No row has " + key.value.name + " = " + String(where?.equals) + "." });
  return { ok: true, value: Array.from({ length: frame.rowCount }, () => frame.data[value.value.id]![at] ?? null) };
}

function newColumnValues(required: { frame: Frame; item: Record<string, unknown> }): Result<Cell[]> {
  const { item } = required;
  if (item.expr !== undefined) return evaluateExpr({ frame: required.frame, expr: item.expr });
  if (item.fn === "baseline") return baseline(required);
  if (dateFns.includes(item.fn as (typeof dateFns)[number])) return dateColumn(required);
  return fail({ code: "bad_derive", message: "Each derive item needs \"name\" and either \"expr\", or \"fn\" (" + dateFns.join("/") + " with \"column\", or baseline with \"value\" and \"where\")." });
}

/** Add computed columns, in order, so later items may use earlier ones. */
export function deriveStep(required: { frame: Frame; items: unknown }): Result<Frame> {
  if (!Array.isArray(required.items) || required.items.length === 0 || required.items.length > 20)
    return fail({ code: "bad_derive", message: "\"derive\" must be a list of 1 to 20 items like {\"name\": \"rate\", \"expr\": {...}}." });
  let frame = required.frame;
  for (const raw of required.items) {
    const item = raw as Record<string, unknown> | null;
    if (!item || typeof item.name !== "string" || item.name.trim() === "") return fail({ code: "bad_derive", message: "Each derive item needs a \"name\"." });
    const values = newColumnValues({ frame, item });
    if (!values.ok) return values;
    const id = newId({ frame });
    const type = values.value.every(value => value === null || typeof value === "number") ? "number" as const : "text" as const;
    const kept = frame.columns.filter(column => column.name !== item.name);
    frame = { ...frame, columns: [...kept, { name: item.name, id, type }], data: { ...frame.data, [id]: values.value } };
  }
  return { ok: true, value: frame };
}
