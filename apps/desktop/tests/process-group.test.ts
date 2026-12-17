import { describe, expect, it, vi } from "vitest";
import { createSignalGroup } from "../src/process-group.js";

describe("POSIX", () => {
 it("signals the negative pid so the whole detached group receives it", () => {
  const kill = vi.fn();
  createSignalGroup({ platform: "darwin", kill, taskkill: vi.fn() })({ pid: 42, signal: "SIGTERM" });
  expect(kill).toHaveBeenCalledWith({ pid: -42, signal: "SIGTERM" });
 });
});

describe("Windows", () => {
 const make = ({ status }: { status: number | null }) => {
  const kill = vi.fn();
  const taskkill = vi.fn(() => status);
  return { kill, taskkill, signal: createSignalGroup({ platform: "win32", kill, taskkill }) };
 };

 it("probes with signal 0 on the pid itself and never runs taskkill", () => {
  const { kill, taskkill, signal } = make({ status: 0 });
  signal({ pid: 42, signal: 0 });
  expect(kill).toHaveBeenCalledWith({ pid: 42, signal: 0 });
  expect(taskkill).not.toHaveBeenCalled();
 });

 it.each(["SIGTERM", "SIGKILL"] as const)("ends the whole tree for %s", name => {
  const { kill, taskkill, signal } = make({ status: 0 });
  signal({ pid: 42, signal: name });
  expect(taskkill).toHaveBeenCalledWith({ pid: 42 });
  expect(kill).not.toHaveBeenCalled();
 });

 it("reports an absent process as ESRCH and any other failure as an error", () => {
  expect(() => make({ status: 128 }).signal({ pid: 42, signal: "SIGTERM" })).toThrow(expect.objectContaining({ code: "ESRCH" }));
  expect(() => make({ status: 1 }).signal({ pid: 42, signal: "SIGTERM" })).toThrow("taskkill failed");
  expect(() => make({ status: null }).signal({ pid: 42, signal: "SIGTERM" })).toThrow("taskkill failed");
 });
});
