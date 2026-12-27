import { expect, it, vi } from "vitest";
import { createDesktopApp } from "../src/index.js";
import { createReminderNotifications } from "../src/reminder-notifications.js";
import type { ServerChannel, ServerReady } from "../src/ports.js";

function doubles() {
 const listeners = new Set<(input: { message: unknown }) => void>();
 const channel: ServerChannel = { send() {}, onMessage: ({ listener }) => { listeners.add(listener); return () => { listeners.delete(listener); }; } };
 const shown: { title: string; body: string; events: Record<string, () => void> }[] = [];
 const window = { isDestroyed: () => false, show: vi.fn(), focus: vi.fn() };
 const effects = {
  notifications: { isSupported: () => true, create({ title, body }: { title: string; body: string }) {
   const events: Record<string, () => void> = {};
   return { on: ({ event, listener }: { event: string; listener: (args: { error: string }) => void }) => { events[event] = () => listener({ error: "" }); },
   show: () => { shown.push({ title, body, events }); } };
  } },
  resolveWindow: vi.fn(async () => window),
  openReminder: vi.fn(),
  log: vi.fn(),
 };
 const send = ({ message }: { message: unknown }) => { for (const listener of listeners) listener({ message }); };
 return { channel, effects, window, shown, send, listeners };
}

it("shows a due reminder and opens it in the window when clicked", async () => {
 const fixture = doubles();
 const notifications = createReminderNotifications({ ...fixture.effects, channel: fixture.channel });
 fixture.send({ message: { om: "browser", t: "open" } });
 fixture.send({ message: { om: "notify", t: "reminder", id: "notice-1", title: "Send the invoice", body: "Due now" } });
 await vi.waitFor(() => expect(fixture.shown).toHaveLength(1));
 expect(fixture.shown[0]).toMatchObject({ title: "Send the invoice", body: "Due now" });
 expect(fixture.effects.openReminder).not.toHaveBeenCalled();
 fixture.shown[0].events.click();
 await vi.waitFor(() => expect(fixture.effects.openReminder).toHaveBeenCalledTimes(1));
 expect(fixture.window.focus).toHaveBeenCalled();
 notifications.close();
 expect(fixture.listeners.size).toBe(0);
});

it("listens on the owned server channel while the app runs", async () => {
 const fixture = doubles();
 const close = vi.fn();
 const attachReminders = vi.fn(() => ({ close }));
 const ready: ServerReady = { studioUrl: "http://127.0.0.1:43210/", channel: fixture.channel, onExit: () => () => {} };
 const success = { ok: true as const, value: undefined };
 const app = createDesktopApp({ attachReminders,
  host: { open: async () => success, reopen: async () => success, close: async () => success },
  children: { start: async () => ({ ok: true, value: ready }), stop: async () => success } });
 await app.start();
 expect(attachReminders).toHaveBeenCalledWith({ channel: fixture.channel });
 await app.stop();
 expect(close).toHaveBeenCalled();
});
