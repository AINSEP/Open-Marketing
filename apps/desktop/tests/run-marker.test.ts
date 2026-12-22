import { describe, expect, it, vi } from "vitest";
import { markRun, type RunMarkerFiles } from "../src/run-marker.js";

const path = "/data/running";
const now = () => new Date("2030-01-02T03:04:05.000Z");

function memoryFiles(): RunMarkerFiles {
 const stored = new Map<string, string>();
 return {
  read: input => stored.get(input.path),
  write: input => { stored.set(input.path, input.text); },
  remove: input => { stored.delete(input.path); },
 };
}

describe("running marker", () => {
 it("reports a run that never released its marker, once", () => {
  const files = memoryFiles();
  const report = vi.fn();
  markRun({ path, files, now, report });
  expect(report).not.toHaveBeenCalled();
  markRun({ path, files, now, report })();
  markRun({ path, files, now, report });
  expect(report.mock.calls).toEqual([[{ message: "The previous run ended without a clean quit (it started 2030-01-02T03:04:05.000Z)" }]]);
 });

 it("never throws when the folder cannot be written", () => {
  const refuse = () => { throw new Error("EACCES"); };
  const report = vi.fn();
  const release = markRun({ path, files: { read: () => undefined, write: refuse, remove: refuse }, now, report });
  expect(release).not.toThrow();
  expect(report).toHaveBeenCalledTimes(2);
 });
});
