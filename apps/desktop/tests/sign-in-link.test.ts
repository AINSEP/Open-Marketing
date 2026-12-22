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
 await expect(requestSignInLink({ channel: fake })).resolves.toBe(url);
 expect(fake.unsubscribe).toHaveBeenCalledOnce();
});

it("returns nothing for a link that is not local, or no answer", async () => {
 await expect(requestSignInLink({ channel: channel({ reply: { om: "signin", t: "link", url: "https://example.com/" } }) }, { timeoutMs: 1 })).resolves.toBeUndefined();
 await expect(requestSignInLink({ channel: channel() }, { timeoutMs: 1 })).resolves.toBeUndefined();
});
