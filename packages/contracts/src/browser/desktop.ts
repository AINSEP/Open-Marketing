import { z } from 'zod';

const tag = 'browser';
export const desktopCommandSchema = z.discriminatedUnion("t", [
 z.strictObject({ om: z.literal(tag), t: z.literal("connect"), id: z.number().int() }),
 z.strictObject({ om: z.literal(tag), t: z.literal("cmd"), id: z.number().int(), tabId: z.number().int(), method: z.string().min(1).max(128),
  params: z.record(z.string(), z.unknown()).optional(), sessionId: z.string().max(128).optional() }),
 z.strictObject({ om: z.literal(tag), t: z.literal("open"), id: z.number().int(), url: z.string().max(2048).optional() }),
 z.strictObject({ om: z.literal(tag), t: z.literal("close"), id: z.number().int(), tabId: z.number().int() }),
 z.strictObject({ om: z.literal(tag), t: z.literal("focus"), id: z.number().int(), tabId: z.number().int() }),
]);
export type DesktopCommand = z.infer<typeof desktopCommandSchema>;

export const desktopHelloSchema = z.object({
    chrome: z.string(), userAgent: z.string(), storagePath: z.string().optional().catch(undefined),
});
const header = { om: z.literal(tag), seq: z.number().int() };
const tabId = z.number().int();
export const desktopMessageSchema = z.discriminatedUnion('t', [
    z.object({ ...header, t: z.literal('res'), id: z.number().int(), result: z.unknown().optional(), error: z.string().optional() }),
    z.object({ ...header, t: z.literal('tab'), tabId, opener: tabId.optional() }),
    z.object({ ...header, t: z.literal('cdp'), tabId, method: z.string(), params: z.record(z.string(), z.unknown()).optional(), sessionId: z.string().optional() }),
    z.object({ ...header, t: z.literal('gone'), tabId, reason: z.string().optional() }),
    z.object({ ...header, t: z.literal('download'), tabId: tabId.optional(), name: z.string(), path: z.string(), bytes: z.number(), state: z.string() }),
]);
export type DesktopMessage = z.infer<typeof desktopMessageSchema>;
type Payload<T> = T extends unknown ? Omit<T, 'om' | 'seq' | 'id'> : never;
export type DesktopRequest = Payload<Exclude<DesktopCommand, { t: 'connect' }>>;
export type DesktopEvent = Payload<Exclude<DesktopMessage, { t: 'res' }>>;
export type DesktopHello = z.infer<typeof desktopHelloSchema>;
