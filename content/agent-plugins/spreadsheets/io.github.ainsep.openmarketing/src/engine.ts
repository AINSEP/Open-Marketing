import { describeTable, type Description } from "./describe.js";
import { loadTable, type LoadedTable } from "./loaded-table.js";
import { runQuery, type QueryOutput } from "./query.js";
import type { Limits, Result } from "./types.js";
import { defaultLimits, fail } from "./types.js";

/** In-memory named tables for one workspace. The host decides how many engines exist and who may reach them. */
export interface SpreadsheetEngine {
  load(required: { name: string; text: string; fileName?: string }): Result<{ table: string; rowCount: number; columns: { name: string; type: string }[] }>;
  describe(required: { table?: string }): Result<Description>;
  query(required: { table?: string; steps: unknown }): Result<QueryOutput & { table: string }>;
  tables(required: Record<string, never>): { name: string; rowCount: number }[];
}

const nameShape = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,59}$/;

function pick(required: { tables: Map<string, LoadedTable>; table?: string }): Result<LoadedTable> {
  const { tables } = required;
  if (required.table === undefined) {
    if (tables.size === 1) return { ok: true, value: [...tables.values()][0]! };
    return fail({ code: "which_table", message: tables.size ? "Say which table: " + [...tables.keys()].join(", ") + "." : "No table is loaded. Load a CSV first." });
  }
  const found = tables.get(required.table);
  return found ? { ok: true, value: found } : fail({ code: "no_table", message: "No table named \"" + required.table + "\". Loaded: " + ([...tables.keys()].join(", ") || "none") + "." });
}

export function createSpreadsheetEngine(required: { limits?: Partial<Limits> }): SpreadsheetEngine {
  const limits: Limits = { ...defaultLimits, ...required.limits };
  const tables = new Map<string, LoadedTable>();
  return {
    load({ name, text, fileName }) {
      if (!nameShape.test(name)) return fail({ code: "bad_name", message: "Table name: letters, digits, space, _ . - only, up to 60 characters." });
      if (!tables.has(name) && tables.size >= limits.maxTables) return fail({ code: "too_many_tables", message: "Already " + limits.maxTables + " tables loaded. Reuse a name to replace one." });
      const loaded = loadTable({ name, text, fileName, limits });
      if (!loaded.ok) return loaded;
      tables.delete(name);
      tables.set(name, loaded.value);
      return { ok: true, value: { table: name, rowCount: loaded.value.rowCount, columns: loaded.value.columns.map(column => ({ name: column.name, type: column.type })) } };
    },
    describe({ table }) {
      const loaded = pick({ tables, table });
      return loaded.ok ? { ok: true, value: describeTable({ loaded: loaded.value }) } : loaded;
    },
    query({ table, steps }) {
      const loaded = pick({ tables, table });
      if (!loaded.ok) return loaded;
      const result = runQuery({ loaded: loaded.value, steps, resultRows: limits.resultRows });
      return result.ok ? { ok: true, value: { table: loaded.value.name, ...result.value } } : result;
    },
    tables: () => [...tables.values()].map(loaded => ({ name: loaded.name, rowCount: loaded.rowCount })),
  };
}
