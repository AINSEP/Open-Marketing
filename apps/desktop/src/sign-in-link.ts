import type { Outcome } from "@open-marketing/contracts";
import { z } from "zod";
import { shellFailureCause } from "./failure-cause.js";
import type { ServerChannel } from "./ports.js";

const replySchema = z.object({ om: z.literal("signin"), t: z.literal("link"), url: z.url().max(2048).startsWith("http://127.0.0.1:") });

const replyEnvelope = replySchema.pick({ om: true, t: true });

/** Request a single-use link over the owned channel. Diagnostic text never includes the reply. */
export function requestSignInLink(required: { channel: ServerChannel }, optional: { timeoutMs?: number } = {}): Promise<Outcome<string>> {
 return new Promise(resolve => {
  let unsubscribe = () => {};
  const finish = (outcome: Outcome<string>) => { clearTimeout(timer); unsubscribe(); resolve(outcome); };
  const timer = setTimeout(() => finish({ ok: false, error: {
   code: "unavailable", message: "The local server did not reply to the sign-in link request", retryable: true,
  } }), optional.timeoutMs ?? 5000);
  try {
   unsubscribe = required.channel.onMessage({ listener: ({ message }) => {
    if (!replyEnvelope.safeParse(message).success) return;
    const reply = replySchema.safeParse(message);
    finish(reply.success ? { ok: true, value: reply.data.url } : { ok: false, error: {
     code: "protocol_mismatch", message: "The local server returned an invalid sign-in link", retryable: false,
    } });
   } });
   required.channel.send({ message: { om: "signin", t: "new" } });
  } catch (error) {
   finish({ ok: false, error: { code: "unavailable", message: "Could not request a sign-in link from the local server", retryable: true, cause: shellFailureCause({ error }) } });
  }
 });
}
