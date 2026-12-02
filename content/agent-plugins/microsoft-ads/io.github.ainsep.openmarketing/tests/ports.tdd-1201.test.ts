import { expect, it } from "vitest";
import { commandSchema, failure, reportCommandSchema } from "../src/ports.js";
import { now } from "./fixtures.js";

it("defaults account discovery to the first full page", () => {
  expect(commandSchema.parse({ kind: "list_accounts" })).toEqual({ kind: "list_accounts", pageIndex: 0, pageSize: 100 });
});

it("bounds report windows to 366 complete UTC days", () => {
  const command = { kind: "report", window: { start: now, end: now + 366 * 86400000 } };
  expect(reportCommandSchema.parse(command)).toEqual(command);
  expect(reportCommandSchema.safeParse({ ...command, window: { ...command.window, end: command.window.end + 86400000 } }).success).toBe(false);
});

it("returns different static messages for different boundary failure codes", () => {
  for (const code of ["unavailable", "forbidden"] as const) {
    expect(failure({ code })).toEqual({ ok: false, error: { code, message: "Microsoft Ads request " + code, retryable: false } });
  }
});
