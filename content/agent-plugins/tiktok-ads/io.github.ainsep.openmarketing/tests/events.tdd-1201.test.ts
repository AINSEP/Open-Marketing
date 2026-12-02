import { expect, it } from "vitest";
import type { AppError } from "@open-marketing/contracts";
import { uncertainFailure } from "../src/events.js";

it("keeps an ambiguous rate-limit response unknown", () => {
  const error: AppError = { code: "limit_exceeded", message: "opaque vendor reason", retryable: false };
  expect(uncertainFailure({ response: { ok: false, error } })).toEqual({ ok: true, value: { status: "unknown" } });
});

it("redacts provider details on an explicit pre-egress denial", () => {
  const error: AppError = { code: "forbidden", message: "opaque vendor reason", retryable: false };
  expect(uncertainFailure({ response: { ok: false, error } })).toEqual({
    ok: false, error: { code: "forbidden", message: "TikTok dispatch denied before egress", retryable: false },
  });
});
