import { expect, it } from "vitest";
import { claimOrReport, namedQuit } from "../src/exit-reasons.js";

it("says why it closed when another copy holds the lock, and nothing when it gets it", () => {
  const lines: string[] = [];
  const report = ({ message }: { message: string }) => { lines.push(message); };
  expect(claimOrReport({ claim: () => true, report })).toBe(true);
  expect(lines).toEqual([]);
  expect(claimOrReport({ claim: () => false, report })).toBe(false);
  expect(lines).toEqual(["closing: another copy of the app is already running"]);
});

it("logs the reason before it quits", () => {
  const steps: string[] = [];
  namedQuit({ reason: "a stop signal", quit: () => steps.push("quit"), report: ({ message }) => steps.push(message) })();
  expect(steps).toEqual(["quit asked: a stop signal", "quit"]);
});
