import { expect, it } from "vitest";
import { tiktokEventsPayloadSchema } from "../src/events-payload.js";
import { conversion } from "./fixtures.js";

const event = {
  event: "CompleteRegistration", event_time: Math.floor(conversion.event.occurredAt / 1000), event_id: conversion.event.eventId,
  user: { email: conversion.event.identifiers.email }, page: { url: conversion.event.identifiers.event_source_url },
};
const input = { event_source: "web", event_source_id: "fixture-pixel", data: [event] };

it("accepts one web event and rejects seeded batch sizes", () => {
  let seed = 321;
  for (let sample = 0; sample < 30; sample++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const count = seed % 8;
    const payload = { ...input, data: Array.from({ length: count }, () => event) };
    const result = tiktokEventsPayloadSchema.safeParse(payload);
    expect(result.success && result.data).toEqual(count === 1 ? payload : false);
  }
});

it("requires at least one supported hashed identifier", () => {
  const result = tiktokEventsPayloadSchema.safeParse({ ...input, data: [{ ...event, user: {} }] });
  expect(result.success).toBe(false);
});
