/** Shared result and limit types. Every failure carries a short code plus a plain sentence the assistant can act on. */
export type Result<T> = { ok: true; value: T } | { ok: false; code: string; message: string };
export type ColumnType = "number" | "text";
export type Cell = string | number | null;
export type Row = Record<string, Cell>;
export interface Limits {
  maxTables: number;
  maxRows: number;
  maxColumns: number;
  maxBytes: number;
  resultRows: number;
}
export const defaultLimits: Limits = { maxTables: 8, maxRows: 500_000, maxColumns: 200, maxBytes: 25 * 1024 * 1024, resultRows: 200 };

export function fail(required: { code: string; message: string }): { ok: false; code: string; message: string } {
  return { ok: false, code: required.code, message: required.message };
}
