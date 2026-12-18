import { describe, expect, it } from "vitest";
import { createSpreadsheetEngine } from "../src/index.js";
import { channels, hillstromShaped } from "./fixtures.js";

function loaded(text = channels) {
  const engine = createSpreadsheetEngine({});
  const result = engine.load({ name: "sales", text });
  expect(result.ok).toBe(true);
  return engine;
}

function rows(engine: ReturnType<typeof loaded>, steps: unknown) {
  const result = engine.query({ steps });
  if (!result.ok) throw new Error(result.message);
  return result.value;
}

describe("spreadsheet engine", () => {
  it("loads, infers types and describes", () => {
    const description = loaded().describe({});
    if (!description.ok) throw new Error(description.message);
    expect(description.value.rowCount).toBe(5);
    expect(description.value.columns.map(c => [c.name, c.type])).toEqual([["date", "text"], ["channel", "text"], ["spend", "number"], ["revenue", "number"], ["clicks", "number"]]);
    expect(description.value.columns[2]).toMatchObject({ min: 0, max: 200 });
    expect(description.value.columns[4]?.blank).toBe(1);
    expect(description.value.sample).toHaveLength(5);
  });

  it("sums spend and revenue by channel, biggest first", () => {
    const out = rows(loaded(), [
      { aggregate: { by: ["channel"], measures: [{ name: "spend", op: "sum", column: "spend" }, { name: "revenue", op: "sum", column: "revenue" }, { name: "n", op: "count" }] } },
      { orderby: [{ column: "revenue", desc: true }] },
    ]);
    expect(out.rows).toEqual([
      { channel: "social", spend: 300, revenue: 700, n: 2 },
      { channel: "search", spend: 150, revenue: 400, n: 2 },
      { channel: "email", spend: 0, revenue: 40, n: 1 },
    ]);
  });

  it("derives roas and percent, with blank for zero divisors", () => {
    const out = rows(loaded(), [
      { aggregate: { by: ["channel"], measures: [{ name: "spend", op: "sum", column: "spend" }, { name: "revenue", op: "sum", column: "revenue" }] } },
      { derive: [{ name: "roas", expr: { op: "div", args: [{ col: "revenue" }, { col: "spend" }] } }, { name: "share", expr: { op: "pct", args: [{ col: "revenue" }, { num: 1140 }] } }] },
      { orderby: ["channel"] },
    ]);
    expect(out.rows.map(r => r.roas)).toEqual([null, Number((400 / 150).toPrecision(12)), Number((700 / 300).toPrecision(12))]);
    expect(out.rows[1]?.share).toBeCloseTo((100 * 400) / 1140, 8);
  });

  it("filters, limits and flags truncation", () => {
    const out = rows(loaded(), [{ filter: [{ column: "spend", op: "gte", value: 50 }, { column: "channel", op: "in", value: ["search", "social"] }] }, { orderby: [{ column: "spend", desc: true }] }, { limit: 2 }]);
    expect(out.rows.map(r => r.spend)).toEqual([200, 100]);
    expect(rows(loaded(), []).truncated).toBe(false);
  });

  it("computes week-over-week with prev", () => {
    const out = rows(loaded(), [
      { derive: [{ name: "week", fn: "week_start", column: "date" }] },
      { aggregate: { by: ["week"], measures: [{ name: "revenue", op: "sum", column: "revenue" }] } },
      { orderby: ["week"] },
      { derive: [{ name: "change_pct", expr: { op: "mul", args: [{ num: 100 }, { op: "div", args: [{ op: "sub", args: [{ col: "revenue" }, { op: "prev", args: [{ col: "revenue" }] }] }, { op: "prev", args: [{ col: "revenue" }] }] }] } }] },
    ]);
    expect(out.rows).toEqual([{ week: "2026-01-05", revenue: 600, change_pct: null }, { week: "2026-01-12", revenue: 540, change_pct: -10 }]);
  });

  it("pivots", () => {
    const out = rows(loaded(), [{ aggregate: { by: ["date", "channel"], measures: [{ name: "rev", op: "sum", column: "revenue" }] } }, { pivot: { index: ["date"], columns: "channel", value: "rev" } }, { orderby: ["date"] }]);
    expect(out.columns).toEqual(["date", "search", "social", "email"]);
    expect(out.rows[1]).toEqual({ date: "2026-01-06", search: 100, social: 200, email: null });
  });

  it("gives Hillstrom conversion rate and lift", () => {
    const out = rows(loaded(hillstromShaped()), [
      { aggregate: { by: ["segment"], measures: [{ name: "customers", op: "count" }, { name: "conv", op: "mean", column: "conversion" }, { name: "spend", op: "mean", column: "spend" }] } },
      { derive: [{ name: "conv_pct", expr: { op: "mul", args: [{ col: "conv" }, { num: 100 }] } }, { name: "control_pct", fn: "baseline", value: "conv_pct", where: { column: "segment", equals: "No E-Mail" } }] },
      { derive: [{ name: "lift_pts", expr: { op: "sub", args: [{ col: "conv_pct" }, { col: "control_pct" }] } }] },
      { orderby: ["segment"] },
    ]);
    const by = Object.fromEntries(out.rows.map(r => [r.segment, r]));
    expect(by["Mens E-Mail"]).toMatchObject({ conv_pct: 30, lift_pts: 20 });
    expect(by["Womens E-Mail"]).toMatchObject({ conv_pct: 20, lift_pts: 10 });
    expect(by["No E-Mail"]).toMatchObject({ conv_pct: 10, lift_pts: 0 });
  });

  it("rejects bad input with plain messages and never evaluates text", () => {
    const engine = loaded();
    const bad = (steps: unknown) => { const r = engine.query({ steps }); return r.ok ? "ok" : r.message; };
    expect(bad([{ filter: [{ column: "nope", op: "eq", value: 1 }] }])).toContain("No column named \"nope\"");
    expect(bad([{ derive: [{ name: "x", expr: { op: "eval", args: [] } }] }])).toContain("Step 1");
    expect(bad([{ aggregate: { measures: [{ name: "t", op: "sum", column: "channel" }] } }])).toContain("number column");
    expect(bad([{ filter: [{ column: "channel", op: "eq", value: "a') || process.exit(1) || ('" }] }, { limit: 1 }])).toBe("ok");
    expect(bad([{ limit: 1, filter: [] }])).toContain("exactly one key");
  });

  it("enforces table and row caps", () => {
    const engine = createSpreadsheetEngine({ limits: { maxTables: 1, maxRows: 2 } });
    expect(engine.load({ name: "a", text: "x\n1\n2" }).ok).toBe(true);
    expect(engine.load({ name: "b", text: "x\n1" }).ok).toBe(false);
    expect(engine.load({ name: "a", text: "x\n1\n2\n3" }).ok).toBe(false);
    expect(engine.tables({})).toEqual([{ name: "a", rowCount: 2 }]);
  });

  it("handles quoted fields, BOM, CRLF and semicolons", () => {
    const engine = createSpreadsheetEngine({});
    engine.load({ name: "q", text: "\uFEFFname;amount\r\n\"Smith; Jo\";1,5\r\n" });
    const out = engine.query({ steps: [] });
    expect(out.ok && out.value.rows[0]).toEqual({ name: "Smith; Jo", amount: "1,5" });
  });
});
