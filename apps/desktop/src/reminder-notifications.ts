/** Shows due reminders sent by the owned local server, using Jini's system-notification channel.
 * A click brings the window forward and opens the alerts list that holds the reminder. */
import { createSystemNotificationChannel, type ElectronNotificationPort, type NotificationFocusWindow } from "@jini-ai/desktop-host/electron";
import { z } from "zod";
import type { ServerChannel } from "./ports.js";

/** Electron effects injected by main.ts. */
export interface ReminderEffects {
 notifications: ElectronNotificationPort;
 /** The Studio window, reopened if the user closed it. */
 resolveWindow(): Promise<NotificationFocusWindow | undefined>;
 openReminder(required: Record<string, never>): void;
 log(required: { message: string }): void;
}

const reminderSchema = z.strictObject({ om: z.literal("notify"), t: z.literal("reminder"), id: z.string().min(1).max(200),
 title: z.string().min(1).max(200), body: z.string().max(300) });

/** @example const reminders = createReminderNotifications({ ...effects, channel }); reminders.close();
 * @complexity O(1) per message; Jini bounds the notifications kept for a click. */
export function createReminderNotifications(required: ReminderEffects & { channel: ServerChannel }): { close(): void } {
 const system = createSystemNotificationChannel({
  notifications: required.notifications,
  resolveWindow: () => required.resolveWindow(),
  onClick: () => required.openReminder({}),
  reportError: ({ error }) => { required.log({ message: `reminder notification failed: ${error instanceof Error ? error.message : String(error)}` }); },
 });
 const close = required.channel.onMessage({ listener: ({ message }) => {
  const reminder = reminderSchema.safeParse(message);
  if (!reminder.success) return;
  const { id, title, body } = reminder.data;
  void system.send({ deliveryId: id, event: { title, body } })
   .catch((error: unknown) => { required.log({ message: `reminder notification failed: ${error instanceof Error ? error.message : String(error)}` }); });
 } });
 return { close };
}
