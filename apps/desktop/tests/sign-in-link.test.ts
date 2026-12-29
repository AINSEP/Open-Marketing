import { expect, it, vi } from "vitest";
import { requestSignInLink } from "../src/sign-in-link.js";

function channel({ reply }: { reply?: object } = {}) {
 let listener: (input: { message: unknown }) => void = () => {};
 const unsubscribe = vi.fn();
 return { unsubscribe, send: () => { if (reply) listener({ message: reply }); },
  onMessage: (input: { listener: typeof listener }) => { listener = input.listener; return unsubscribe; } };
}

it("returns the server's new link and stops listening", async () => {
 const url = "http://127.0.0.1:4000/bootstrap?token=abc";
 const fake = channel({ reply: { om: "signin", t: "link", url } });
 await expect(requestSignInLink({ channel: fake })).resolves.toEqual({ ok: true, value: url });
 expect(fake.unsubscribe).toHaveBeenCalledOnce();
});

it("distinguishes an invalid reply from a missing reply", async () => {
 await expect(requestSignInLink({ channel: channel({ reply: { om: "signin", t: "link", url: "https://example.com/?token=secret" } }) }))
  .resolves.toEqual({ ok: false, error: { code: "protocol_mismatch", message: "The local server returned an invalid sign-in link", retryable: false } });
 await expect(requestSignInLink({ channel: channel() }, { timeoutMs: 1 }))
  .resolves.toMatchObject({ ok: false, error: { code: "unavailable", message: "The local server did not reply to the sign-in link request" } });
});

it("cleans up and reports a failed send without exposing the exception message", async () => {
 const fake = channel();
 fake.send = () => { throw Object.assign(new Error("token=secret"), { code: "EIO" }); };
 await expect(requestSignInLink({ channel: fake })).resolves.toEqual({ ok: false, error: {
  code: "unavailable", message: "Could not request a sign-in link from the local server", retryable: true, cause: "EIO",
 } });
 expect(fake.unsubscribe).toHaveBeenCalledOnce();
});
