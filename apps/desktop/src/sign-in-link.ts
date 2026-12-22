import { z } from "zod";
import type { ServerChannel } from "./ports.js";

const replySchema = z.object({ om: z.literal("signin"), t: z.literal("link"), url: z.url().max(2048).startsWith("http://127.0.0.1:") });

/** Ask the owned server for a new single-use sign-in link. Undefined when it does not answer. Never log the link.
 * @example const url = await requestSignInLink({ channel });
 */
export function requestSignInLink(required: { channel: ServerChannel }, optional: { timeoutMs?: number } = {}): Promise<string | undefined> {
 return new Promise(resolve => {
  const finish = ({ url }: { url?: string } = {}) => { clearTimeout(timer); unsubscribe(); resolve(url); };
  const unsubscribe = required.channel.onMessage({ listener: ({ message }) => {
   const reply = replySchema.safeParse(message);
   if (reply.success) finish({ url: reply.data.url });
  } });
  const timer = setTimeout(() => finish(), optional.timeoutMs ?? 5000);
  required.channel.send({ message: { om: "signin", t: "new" } });
 });
}
