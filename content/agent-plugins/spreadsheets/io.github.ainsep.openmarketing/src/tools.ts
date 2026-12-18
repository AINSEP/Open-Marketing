import type { SpreadsheetEngine } from "./engine.js";
import type { Result } from "./types.js";
import { fail } from "./types.js";

export interface ToolDescriptor {
  name: string;
  description: string;
  searchKeywords: string[];
  inputSchema: Record<string, unknown>;
  needsAttachment: boolean;
}

const tableProp = { type: "string", description: "Table name. Optional when only one table is loaded." };

export const tools: ToolDescriptor[] = [
  {
    name: "spreadsheet_load",
    description: "Load a CSV or TSV file the user attached to the chat into a named table so it can be analyzed. Call this first. Then call spreadsheet_describe.",
    searchKeywords: ["csv", "spreadsheet", "excel", "table", "data", "upload", "attachment", "load", "open file", "tsv"],
    inputSchema: { type: "object", additionalProperties: false, properties: { attachmentId: { type: "string", description: "Id of the attached CSV/TSV file." }, attachmentName: { type: "string", description: "File name of the attached CSV/TSV file, when the id is not known." }, table: { type: "string", description: "Name to give the table, for example sales. Default: the file name." } } },
    needsAttachment: true,
  },
  {
    name: "spreadsheet_describe",
    description: "Show a loaded table: its columns, column types, row count, 5 sample rows, and per column min, max, average or most common values. Use it before querying so you know the exact column names.",
    searchKeywords: ["csv", "spreadsheet", "excel", "table", "data", "columns", "summary", "describe", "profile", "analyze"],
    inputSchema: { type: "object", additionalProperties: false, properties: { table: tableProp } },
    needsAttachment: false,
  },
  {
    name: "spreadsheet_query",
    description: "Analyze a loaded table with a recipe of steps: filter, derive (percentage, ratio, difference, date parts), aggregate (group by with sum, mean, count, min, max, median, distinct), orderby, limit, select, pivot. Returns up to 200 rows plus a truncated flag. Read the spreadsheets skill for recipes.",
    searchKeywords: ["csv", "spreadsheet", "excel", "table", "data", "analyze", "percentage", "group by", "sum", "average", "total", "top", "pivot", "conversion rate", "lift", "compare"],
    inputSchema: { type: "object", additionalProperties: false, required: ["steps"], properties: { table: tableProp, steps: { type: "array", maxItems: 12, description: "Ordered steps. Each step is an object with exactly one key: filter, derive, aggregate, orderby, limit, select or pivot.", items: { type: "object" } } } },
    needsAttachment: false,
  },
];

function text(required: { input: Record<string, unknown>; key: string }): string | undefined {
  const value = required.input[required.key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** Run one tool. `readAttachment` is the host's read-only bytes port; the plugin never touches files itself. */
export async function invokeTool(required: {
  engine: SpreadsheetEngine; name: string; input: unknown;
  readAttachment: (required: { attachmentId?: string; attachmentName?: string }) => Promise<Result<{ name: string; text: string }>>;
}): Promise<Result<unknown>> {
  const input = required.input && typeof required.input === "object" && !Array.isArray(required.input) ? required.input as Record<string, unknown> : {};
  const table = text({ input, key: "table" });
  if (required.name === "spreadsheet_describe") return required.engine.describe({ table });
  if (required.name === "spreadsheet_query") return required.engine.query({ table, steps: input.steps });
  if (required.name !== "spreadsheet_load") return fail({ code: "unknown_tool", message: "Unknown tool " + required.name });
  const attachmentId = text({ input, key: "attachmentId" });
  const attachmentName = text({ input, key: "attachmentName" });
  if (!attachmentId && !attachmentName) return fail({ code: "bad_input", message: "Pass attachmentId, or attachmentName for a file attached in chat." });
  const file = await required.readAttachment({ ...(attachmentId ? { attachmentId } : {}), ...(attachmentName ? { attachmentName } : {}) });
  if (!file.ok) return file;
  const name = table ?? file.value.name.replace(/\.(csv|tsv)$/i, "").replace(/[^A-Za-z0-9 _.-]/g, "_").slice(0, 60);
  return required.engine.load({ name: /^[A-Za-z0-9]/.test(name) ? name : "table_" + name, text: file.value.text, fileName: file.value.name });
}
