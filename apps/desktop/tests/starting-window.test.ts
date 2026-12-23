import { describe, expect, it, vi } from "vitest";
import { supportedLocales } from "@open-marketing/contracts";
import { announceStarting, startingLocale, startingMessages, startingWindowDelayMs, type StartingWindowPorts } from "../src/starting-window.js";

function fixture() {
 const window = { loadUrl: vi.fn(async (_required: { url: string }) => {}), show: vi.fn(), destroy: vi.fn() };
 const cancel = vi.fn();
 let elapse = () => {};
 const ports: StartingWindowPorts = {
  createWindow: vi.fn(() => window),
  schedule: vi.fn(required => { elapse = required.callback; return cancel; }),
 };
 return { window, ports, cancel, elapse: () => elapse() };
}

describe("starting window", () => {
 it("tells the owner why nothing is open yet once a start outlasts the delay", async () => {
  const fake = fixture();
  const starting = announceStarting({ systemLocale: "de-AT" }, fake.ports);
  expect(fake.ports.schedule).toHaveBeenCalledWith(expect.objectContaining({ delayMs: startingWindowDelayMs }));
  expect(fake.ports.createWindow).not.toHaveBeenCalled();
  fake.elapse();
  await Promise.resolve();
  const url = fake.window.loadUrl.mock.calls[0]![0].url;
  expect(decodeURIComponent(url)).toContain(startingMessages.de);
  expect(fake.window.show).toHaveBeenCalled();
  starting.dismiss();
  expect(fake.window.destroy).toHaveBeenCalled();
 });

 it("opens nothing when the app starts before the delay", () => {
  const fake = fixture();
  announceStarting({ systemLocale: "en-US" }, fake.ports).dismiss();
  expect(fake.cancel).toHaveBeenCalled();
  expect(fake.ports.createWindow).not.toHaveBeenCalled();
 });

 it("has a line for every supported language and picks it from the system locale", () => {
  expect(Object.keys(startingMessages).sort()).toEqual([...supportedLocales].sort());
  expect(["pt-PT", "zh-Hant-HK", "zh-Hans", "fr", "xx"].map(systemLocale => startingLocale({ systemLocale })))
   .toEqual(["pt-BR", "zh-TW", "zh-CN", "fr", "en"]);
 });
});
