import { expect, it } from "vitest";
import { accountSchema, whatsappReadCommandSchema } from "../src/commands.js";
import { sendMessage } from "../src/broadcast.js";
import { createWhatsAppBusinessAdapter, readBody } from "../src/transport.js";
import type { WhatsAppBusinessAdapter } from "../src/ports.js";
import { approvedTemplate, broadcastFixture, configuration, context, fixtureRates, invocation, now, pendingResponse, resourceBinding } from "./fixtures.js";

const recipient = "+15555550100";
const intent = { context, recipient, deliveryId: "template-1", message: { template: {
  name: approvedTemplate.name, language: approvedTemplate.language, bodyParameters: ["Café", "🍰 & tea"],
} } };
const accepted = { ok: true, value: { status: "accepted", deliveryId: intent.deliveryId, providerMessageId: "wamid.fixture" } };
const graph = "https://graph.facebook.com/v26.0";

it("normalizes the omitted Graph page size and preserves seeded valid page sizes", () => {
  expect(whatsappReadCommandSchema.parse({ kind: "list_templates" })).toEqual({ kind: "list_templates", limit: 100 });
  let seed = 1201;
  const limits = [1, 100];
  for (let i = 0; i < 30; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    limits.push(1 + seed % 100);
  }
  for (const limit of limits) {
    expect(whatsappReadCommandSchema.parse({ kind: "list_senders", limit, after: "cursor+/" }))
      .toEqual({ kind: "list_senders", limit, after: "cursor+/" });
  }
});

it("rejects a page above the Graph read limit", () => {
  const result = whatsappReadCommandSchema.safeParse({ kind: "list_templates", limit: 101 });
  expect(result.success ? result.data : result.error.issues.map(issue => ({ code: issue.code, path: issue.path })))
    .toEqual([{ code: "too_big", path: ["limit"] }]);
});

it("preserves a Graph account ID beyond JavaScript integer precision", () => {
  expect(accountSchema.parse({ id: "9007199254740993", name: "Store", access_token: "discard-this" }))
    .toEqual({ id: "9007199254740993", name: "Store" });
});

it("keeps the Graph cursor opaque on a timed-out read and fresh retry", async () => {
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  let sawFirst = false;
  const deadlines: AbortController[] = [];
  const adapterDependencies: Parameters<typeof createWhatsAppBusinessAdapter>[0] = {
    configuration, clock: { now: () => now }, observer: { observe() {} },
    credentials: { async access(input) {
      expect(input).toEqual({ connectionId: configuration.connectionId, accountId: resourceBinding.wabaId });
      return { ok: true, value: { accessToken: JSON.stringify({ accessToken: "synthetic-secret", wabaId: resourceBinding.wabaId }) } };
    } },
    createDeadline({ timeoutMs }) {
      expect(timeoutMs).toBe(15000);
      const deadline = new AbortController();
      deadlines.push(deadline);
      return deadline.signal;
    },
    async fetch(url, init) {
      expect(String(url)).toBe(graph + "/123/message_templates?fields=id%2Cname%2Clanguage%2Cstatus%2Ccategory&limit=3&after=alpha%2B%2F%3D");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer synthetic-secret");
      if (sawFirst) return Response.json({ data: [{ ...approvedTemplate, tainted: "discard" }] });
      sawFirst = true;
      return pendingResponse({ signal: init!.signal!, phase: "body", ready: release });
    },
  };
  const adapter: WhatsAppBusinessAdapter = createWhatsAppBusinessAdapter(adapterDependencies);
  const input = invocation({ command: { kind: "list_templates", limit: 3, after: "alpha+/=" } });
  const pending = adapter.invoke(input);
  expect(await Promise.race([waiting.then(() => "reading"), pending.then(() => "finished")])).toBe("reading");
  deadlines[0]!.abort(new DOMException("Graph timeout", "TimeoutError"));
  expect(await pending).toEqual({ ok: false, error: { code: "unavailable", message: "WhatsApp Business request failed", retryable: false } });
  expect(await adapter.invoke({ ...input, operationId: "fresh-page" })).toEqual({ ok: true, value: {
    operationId: "fresh-page", data: { items: [approvedTemplate], cursor: null },
  } });
});

it("reports an empty Graph response as an invalid protocol response", async () => {
  expect(await readBody({ response: new Response(null, { status: 204 }) })).toEqual({ ok: false, error: {
    code: "protocol_mismatch", message: "WhatsApp Business request failed", retryable: false,
  } });
});

function exactFetch({ setup, parameters }: { setup: ReturnType<typeof broadcastFixture>; parameters: string[] }): typeof fetch {
  return async (url, init) => {
    if (init?.method === "POST") {
      expect(String(url)).toBe(graph + "/456/messages");
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer synthetic-secret");
      expect(JSON.parse(String(init.body))).toEqual({
        messaging_product: "whatsapp", recipient_type: "individual", to: "15555550100", type: "template",
        template: { name: approvedTemplate.name, language: { code: approvedTemplate.language },
          components: parameters.length ? [{ type: "body", parameters: parameters.map(text => ({ type: "text", text })) }] : [] },
      });
    } else {
      expect(init?.method).toBe("GET");
      expect([graph + "/123?fields=currency", graph + "/123/message_templates?fields=id%2Cname%2Clanguage%2Cstatus%2Ccategory&name=fixture&limit=100"]).toContain(String(url));
    }
    return setup.dependencies.fetch(url, init);
  };
}

it("submits ordered template text unchanged, including Unicode and form metacharacters", async () => {
  const setup = broadcastFixture();
  const dependencies = { ...setup.dependencies, fetch: exactFetch({ setup, parameters: intent.message.template.bodyParameters }) };
  expect(await sendMessage({ ...intent, dependencies }, { rates: fixtureRates })).toEqual(accepted);
});

it("uses an empty components array for a template without body parameters", async () => {
  const setup = broadcastFixture();
  const dependencies = { ...setup.dependencies, fetch: exactFetch({ setup, parameters: [] }) };
  const message = { template: { ...intent.message.template, bodyParameters: [] } };
  expect(await sendMessage({ ...intent, message, dependencies }, { rates: fixtureRates })).toEqual(accepted);
});

it("preserves the timed-out submission as unknown on a second call with the same key", async () => {
  const setup = broadcastFixture();
  const strict = exactFetch({ setup, parameters: intent.message.template.bodyParameters });
  let started!: () => void;
  const submitted = new Promise<void>(resolve => { started = resolve; });
  let attempts = 0;
  const dependencies = { ...setup.dependencies, fetch: (async (url, init) => {
    const response = await strict(url, init);
    if (init?.method !== "POST") return response;
    if (++attempts > 1) return response;
    return pendingResponse({ signal: init.signal!, phase: "fetch", ready: started });
  }) as typeof fetch };
  const send = () => sendMessage({ ...intent, dependencies }, { rates: fixtureRates });
  const pending = send();
  expect(await Promise.race([submitted.then(() => "sent"), pending.then(() => "finished")])).toBe("sent");
  setup.deadlines.at(-1)!.controller.abort(new DOMException("Send deadline", "TimeoutError"));
  const unknown = { ok: true, value: { status: "unknown", deliveryId: intent.deliveryId } };
  expect(await pending).toEqual(unknown);
  expect(await send()).toEqual(unknown);
  expect(setup.ledger.get(intent.deliveryId)?.outcome).toEqual(unknown);
});

it("honors consent withdrawal while pricing is pending and accepts a fresh approved request", async () => {
  const setup = broadcastFixture();
  const strict = exactFetch({ setup, parameters: intent.message.template.bodyParameters });
  let enter!: () => void;
  let resume!: () => void;
  const waiting = new Promise<void>(resolve => { enter = resolve; });
  const barrier = new Promise<void>(resolve => { resume = resolve; });
  let first = true;
  const dependencies = { ...setup.dependencies, fetch: (async (url, init) => {
    if (init?.method === "POST") expect(setup.state.consent).toBe(true);
    const response = await strict(url, init);
    if (first && String(url) === graph + "/123?fields=currency") {
      first = false;
      enter();
      await barrier;
    }
    return response;
  }) as typeof fetch };
  const submit = () => sendMessage({ ...intent, dependencies }, { rates: fixtureRates });
  const pending = submit();
  expect(await Promise.race([waiting.then(() => "pricing"), pending.then(() => "finished")])).toBe("pricing");
  setup.state.consent = false;
  resume();
  expect(await pending).toEqual({ ok: false, error: { code: "forbidden", message: "fixture denial", retryable: false } });
  expect(setup.ledger.get(intent.deliveryId)).toBeUndefined();
  setup.state.consent = true;
  expect(await submit()).toEqual(accepted);
  expect(setup.ledger.get(intent.deliveryId)?.outcome).toEqual(accepted);
});
