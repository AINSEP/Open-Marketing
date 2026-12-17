import { expect, it } from "vitest";
import { createDesktopLog, type LogFiles } from "../src/desktop-log.js";

function fakeFiles() {
 const disk = new Map<string, string>();
 const dirs: string[] = [];
 const files: LogFiles = {
  makeDirectory: ({ path }) => { dirs.push(path); },
  append: ({ path, text }) => { disk.set(path, (disk.get(path) ?? "") + text); },
  size: ({ path }) => disk.get(path)?.length ?? 0,
  rename: ({ from, to }) => { const text = disk.get(from); if (text === undefined) throw new Error("ENOENT"); disk.delete(from); disk.set(to, text); },
  remove: ({ path }) => { disk.delete(path); },
 };
 return { disk, dirs, files };
}
const now = () => new Date("2026-12-17T10:00:00.000Z");

it("creates the logs directory once and writes timestamped lines to app.log", () => {
 const { disk, dirs, files } = fakeFiles();
 const log = createDesktopLog({ files, directory: "/logs/", now });
 log.info({ message: "ready" });
 log.error({ message: "render-process-gone reason=crashed\nsecond line" });
 expect(log.path).toBe("/logs/app.log");
 expect(dirs).toEqual(["/logs/"]);
 expect(disk.get("/logs/app.log")).toBe("2026-12-17T10:00:00.000Z INFO ready\n2026-12-17T10:00:00.000Z ERROR render-process-gone reason=crashed\n  second line\n");
});

it("rotates past the size limit, keeps a bounded number of files and drops the oldest", () => {
 const { disk, files } = fakeFiles();
 const log = createDesktopLog({ files, directory: "/logs", now }, { maxBytes: 100, keep: 2 });
 for (let index = 0; index < 12; index++) log.info({ message: `entry ${index} ${"x".repeat(30)}` });
 expect([...disk.keys()].sort()).toEqual(["/logs/app.1.log", "/logs/app.2.log", "/logs/app.log"]);
 expect(disk.get("/logs/app.log")).toContain("entry 11");
 expect(disk.get("/logs/app.2.log")).not.toContain("entry 0 ");
});

it("never throws when the disk fails", () => {
 const { files } = fakeFiles();
 const log = createDesktopLog({ files: { ...files, append: () => { throw new Error("disk full"); } }, directory: "/logs", now });
 expect(() => log.error({ message: "x" })).not.toThrow();
});
