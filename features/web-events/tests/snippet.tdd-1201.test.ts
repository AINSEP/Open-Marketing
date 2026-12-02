import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { webEventSnippetSource } from "../index.js";
import { destinationUrl } from "./fixtures.js";

type Bootstrap = (input: {
  now(): number; nextId(): string; location: { search: string; href: string };
  fetch: typeof globalThis.fetch; consent: Promise<unknown>;
}) => Promise<unknown>;

it("waits for literal consent before posting a sanitized landing", async () => {
  const source = webEventSnippetSource({ collectionPath: "/collect" });
  if (!source.ok) throw new Error("Snippet setup failed");
  const bootstrap = runInNewContext(source.value, { URLSearchParams, URL }) as Bootstrap;
  const collected: unknown[] = [];
  // The generated snippet invokes the browser fetch ABI.
  const fetch: typeof globalThis.fetch = async (path, init) => {
    if (path !== "/collect" || init?.method !== "POST" || typeof init.body !== "string") throw new Error("Unexpected collection request");
    collected.push(JSON.parse(init.body));
    return new Response(null, { status: 204 });
  };
  const browser = {
    now: () => 100, nextId: () => "recorded-landing", fetch,
    location: { search: "?gclid=click&email=private", href: destinationUrl + "?email=private#hidden" },
  };
  const choice = Promise.withResolvers<unknown>();
  const pending = bootstrap({ ...browser, consent: choice.promise });
  expect(collected).toEqual([]);
  choice.resolve("true");
  await pending;
  expect(collected).toEqual([]);
  await bootstrap({ ...browser, consent: Promise.resolve(true) });
  expect(collected).toEqual([{
    eventId: "recorded-landing", schema: "om.web.landing", version: 1, source: "first-party",
    name: "landing", occurredAt: 100, consent: true, properties: { gclid: "click", pageUrl: destinationUrl },
  }]);
});
