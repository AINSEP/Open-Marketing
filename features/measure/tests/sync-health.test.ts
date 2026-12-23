/** When failing result fetches are told, and how long the schedule waits. */
import { describe, expect, it } from "vitest";
import { assessSync } from "../index.js";
import type { SyncHistory } from "../index.js";

const minute = 60_000;
const hour = 60 * minute;
const start = 1_000_000_000;
const failing = (required: { span: number; code: SyncHistory["lastCode"] }): SyncHistory =>
  ({ lastSuccessAt: null, failingSince: start, lastFailureAt: start + required.span, lastCode: required.code });
const assess = (history: SyncHistory, connectedAt: number | null = null) => assessSync({ history, reconnectRequired: false, connectedAt });

describe("assessSync", () => {
  it("tells a refusal at once and waits before the next try", () => {
    expect(assess(failing({ span: 0, code: "forbidden" }))).toEqual({ reason: "access_refused", since: start,
      lastSuccessAt: null, retrying: true, nextAttemptAt: start + 15 * minute });
    expect(assess(failing({ span: 0, code: "unauthenticated" }))).toMatchObject({ reason: "sign_in_expired" });
  });

  it("doubles the wait with each refused try, up to a day", () => {
    expect(assess(failing({ span: 2 * hour, code: "forbidden" }))?.nextAttemptAt).toBe(start + 4 * hour);
    expect(assess(failing({ span: 700 * hour, code: "forbidden" }))?.nextAttemptAt).toBe(start + 724 * hour);
  });

  it("stays quiet about a short failure and tells a day-long one without slowing", () => {
    expect(assess(failing({ span: 23 * hour, code: "unavailable" }))).toBeNull();
    expect(assess(failing({ span: 24 * hour, code: "limit_exceeded" }))).toMatchObject({ reason: "platform_unreachable", nextAttemptAt: null });
    expect(assess(failing({ span: 24 * hour, code: null }))).toMatchObject({ reason: "fetch_failed", nextAttemptAt: null });
  });

  it("goes back to normal after a success or a new sign-in", () => {
    expect(assess({ lastSuccessAt: start, failingSince: null, lastFailureAt: start - hour, lastCode: null })).toBeNull();
    expect(assess(failing({ span: hour, code: "forbidden" }), start + 2 * hour)).toBeNull();
    expect(assess(failing({ span: 3 * hour, code: "forbidden" }), start + 2 * hour))
      .toMatchObject({ since: start + 2 * hour, nextAttemptAt: start + 4 * hour });
  });

  it("reports a connection waiting for a new sign-in as not retrying", () => {
    expect(assessSync({ reconnectRequired: true, connectedAt: null })).toEqual({ reason: "sign_in_expired", since: null,
      lastSuccessAt: null, retrying: false, nextAttemptAt: null });
  });
});
