import assert from "node:assert/strict";
import { test } from "node:test";
import { createPublishPost } from "../src/posts.ts";
import { context, fixture } from "./fixtures.ts";

const connection = { connectionId: "connection", accountId: "accounts/1/locations/2" };
const endpoint = "https://mybusiness.googleapis.com/v4/" + connection.accountId + "/localPosts";
const call = { context, connection, input: { text: "Nous sommes ouverts à 8 h.", languageCode: "fr" } };
const postId = connection.accountId + "/localPosts/a";
const published = { ok: true, value: { status: "published", postId } };
const unknown = { ok: true, value: { status: "unknown" } };

function assertPost({ url, init, body, token }: { url: string; init?: RequestInit; body: object; token: string }) {
  assert.equal(url, endpoint);
  assert.equal(init?.method, "POST");
  assert.equal(init?.redirect, "error");
  assert.equal(new Headers(init?.headers).get("authorization"), "Bearer " + token);
  assert.deepEqual(JSON.parse(String(init?.body)), body);
}

function postBody(input: { text: string; languageCode?: string }) {
  return { topicType: "STANDARD", summary: input.text, ...(input.languageCode ? { languageCode: input.languageCode } : {}) };
}

test("publishes independent text and credentials when a second Update completes before the first", async () => {
  let release!: () => void;
  let entered!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const barrier = new Promise<void>(resolve => { release = resolve; });
  let first = true;
  const subsequent = { ...call, context: { ...context, correlationId: "second-correlation" }, input: { text: "Second Update" } };
  const secondPostId = connection.accountId + "/localPosts/b";
  const setup = fixture({ async fetch(url, init) {
    const token = new Headers(init?.headers).get("authorization");
    if (token === "Bearer first-token") {
      assertPost({ url: String(url), init, body: postBody(call.input), token: "first-token" });
      return Response.json({ name: postId, state: "LIVE" });
    }
    assertPost({ url: String(url), init, body: postBody(subsequent.input), token: "second-token" });
    return Response.json({ name: secondPostId, state: "PROCESSING" });
  } });
  const publish = createPublishPost({ ...setup.capabilityDependencies, credentials: {
    async access(input) {
      assert.deepEqual(input, connection);
      if (!first) return { ok: true, value: { accessToken: "second-token" } };
      first = false;
      entered();
      await barrier;
      return { ok: true, value: { accessToken: "first-token" } };
    },
  } });
  const firstPost = publish(call);
  assert.equal(await Promise.race([waiting.then(() => "waiting"), firstPost.then(() => "finished")]), "waiting");
  try {
    assert.deepEqual(await publish(subsequent), { ok: true, value: { status: "processing", postId: secondPostId } });
  } finally {
    release();
  }
  assert.deepEqual(await firstPost, published);
  assert.deepEqual(setup.observations.map(({ correlationId, outcome }) => ({ correlationId, outcome })), [
    { correlationId: "second-correlation", outcome: "processing" },
    { correlationId: "correlation", outcome: "published" },
  ]);
});

test("reports a broker exception before publishing and reads fresh credentials on explicit retry", async () => {
  let first = true;
  const setup = fixture({ async fetch(url, init) {
    assertPost({ url: String(url), init, body: postBody(call.input), token: "new-token" });
    return Response.json({ name: postId, state: "LIVE" });
  } });
  const publish = createPublishPost({ ...setup.capabilityDependencies, credentials: {
    async access(input) {
      assert.deepEqual(input, connection);
      if (!first) return { ok: true, value: { accessToken: "new-token" } };
      first = false;
      throw new Error("synthetic broker exception");
    },
  } });
  assert.deepEqual(await publish(call), { ok: false, error: {
    code: "unavailable", message: "GBP credentials unavailable; reconnect", retryable: false,
  } });
  assert.deepEqual(await publish(call), published);
});

test("returns unknown after the host timeout interrupts an in-flight Update POST", async () => {
  const timeout = new AbortController();
  let start!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const setup = fixture({ async fetch(url, init) {
    assertPost({ url: String(url), init, body: postBody(call.input), token: "fixture-token-never-real" });
    const signal = init?.signal;
    assert.ok(signal);
    assert.equal(signal, timeout.signal);
    return new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      start();
    });
  } });
  const pending = createPublishPost(setup.capabilityDependencies)(call, { signal: timeout.signal });
  assert.equal(await Promise.race([started.then(() => "submitted"), pending.then(() => "finished")]), "submitted");
  timeout.abort(new DOMException("Host publish deadline", "TimeoutError"));
  assert.deepEqual(await pending, unknown);
  assert.deepEqual(setup.observations, [{
    operation: "google-business-profile.publish", outcome: "unknown", correlationId: "correlation", traceId: "trace", runId: "run",
  }]);
});

test("distinguishes a definite Google rejection from a possibly submitted server error", async () => {
  let status = 400;
  const setup = fixture({ async fetch(url, init) {
    assertPost({ url: String(url), init, body: postBody(call.input), token: "fixture-token-never-real" });
    return new Response("synthetic Google error", { status });
  } });
  const publish = createPublishPost(setup.capabilityDependencies);
  assert.deepEqual(await publish(call), { ok: false, error: { code: "invalid_input", message: "GBP rejected the Update", retryable: false } });
  status = 503;
  assert.deepEqual(await publish(call), unknown);
});
