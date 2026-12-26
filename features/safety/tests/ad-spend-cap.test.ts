import { expect, it } from "vitest";
import type { AdSpendCap } from "../index.js";
import { adSpendCapView, capDecision } from "../src/ad-spend-cap.js";

const DAY_MS = 86_400_000;
const NOW = Date.parse("2026-12-03T00:00:00Z");
const base = { timezone: "UTC", now: NOW, reservations: [] };
function cap(required: { daily: number; monthly: number }): AdSpendCap {
 return { daily: { minorUnits: required.daily, currency: "USD" }, monthly: { minorUnits: required.monthly, currency: "USD" }, revision: 1 };
}
function exposure(required: { amount: number; start?: number; end?: number; currency?: string }) {
 return { amount: { minorUnits: required.amount, currency: required.currency ?? "USD" }, window: { start: required.start ?? NOW, end: required.end ?? NOW + DAY_MS } };
}

it("allows an unset cap or null exposure", () => {
 expect(capDecision({ ...base, cap: null, candidate: exposure({ amount: 6000 }) })).toEqual({ allowed: true });
 expect(capDecision({ ...base, cap: cap({ daily: 1, monthly: 1 }), candidate: null })).toEqual({ allowed: true });
});

it("allows equality and denies one minor unit over the daily cap", () => {
 const input = { ...base, cap: cap({ daily: 6000, monthly: 20000 }) };
 expect(capDecision({ ...input, candidate: exposure({ amount: 6000 }) })).toEqual({ allowed: true });
 expect(capDecision({ ...input, candidate: exposure({ amount: 6001 }) })).toEqual({ allowed: false, period: "daily", remaining: 6000, needed: 6001,
  message: "Workspace daily ad-spend cap: 60.00 USD left on 2026-12-03; this needs 60.01 USD" });
});

it("counts the entire touched month, including reservations that do not share a candidate day", () => {
 const candidate = exposure({ amount: 6000 });
 const reservations = [exposure({ amount: 8000, start: NOW - DAY_MS, end: NOW })];
 const input = { ...base, reservations, candidate };
 expect(capDecision({ ...input, cap: cap({ daily: 8000, monthly: 14000 }) })).toEqual({ allowed: true });
 expect(capDecision({ ...input, cap: cap({ daily: 8000, monthly: 13999 }) })).toEqual({ allowed: false, period: "monthly", remaining: 5999, needed: 6000,
  message: "Workspace monthly ad-spend cap: 59.99 USD left on 2026-12; this needs 60.00 USD" });
});

it("rounds shares up and charges only the days falling in each touched month", () => {
 const start = Date.parse("2026-11-30T08:00:00Z");
 const candidate = exposure({ amount: 9001, start, end: start + 3 * DAY_MS });
 const input = { ...base, timezone: "America/Los_Angeles", candidate };
 expect(capDecision({ ...input, cap: cap({ daily: 3001, monthly: 6002 }) })).toEqual({ allowed: true });
 expect(capDecision({ ...input, cap: cap({ daily: 3001, monthly: 6001 }) })).toMatchObject({ allowed: false, period: "monthly", needed: 6002, message: expect.stringContaining("2026-12") });
});

it.each([
 { start: "2026-03-08T05:00:00Z", end: "2026-03-09T04:00:00Z", share: 6000 },
 { start: "2026-11-01T04:00:00Z", end: "2026-11-02T05:00:00Z", share: 3000 },
])("uses owner-local midnight across a DST transition ($start)", ({ start, end, share }) => {
 const candidate = exposure({ amount: 6000, start: Date.parse(start), end: Date.parse(end) });
 const input = { ...base, timezone: "America/New_York", candidate };
 expect(capDecision({ ...input, cap: cap({ daily: share, monthly: share }) })).toEqual({ allowed: true });
 expect(capDecision({ ...input, cap: cap({ daily: share - 1, monthly: share }) })).toMatchObject({ allowed: false, period: "daily", needed: share });
});

it("fails closed for mismatched currencies, invalid timezone and flights longer than 400 days", () => {
 const input = { ...base, cap: cap({ daily: 6000, monthly: 20000 }), candidate: exposure({ amount: 6000 }) };
 expect(capDecision({ ...input, candidate: exposure({ amount: 6000, currency: "EUR" }) })).toMatchObject({ allowed: false, message: expect.stringContaining("currency mismatch") });
 expect(capDecision({ ...input, reservations: [exposure({ amount: 1, currency: "EUR" })] })).toMatchObject({ allowed: false, message: expect.stringContaining("currency mismatch") });
 expect(capDecision({ ...input, timezone: "Not/A_Zone" })).toMatchObject({ allowed: false, message: expect.stringContaining("invalid owner timezone") });
 expect(capDecision({ ...input, candidate: exposure({ amount: 6000, end: NOW + 400 * DAY_MS }) })).toEqual({ allowed: true });
 expect(capDecision({ ...input, candidate: exposure({ amount: 6000, end: NOW + 400 * DAY_MS + 1 }) })).toMatchObject({ allowed: false, message: expect.stringContaining("400 days") });
});

it("ignores reservations without an amount or window and retains completed days through their month", () => {
 const input = { ...base, candidate: exposure({ amount: 6000 }), cap: cap({ daily: 6000, monthly: 9999 }) };
 const past = exposure({ amount: 4000, start: NOW - DAY_MS, end: NOW });
 expect(capDecision({ ...input, reservations: [{ amount: null, window: past.window }, { amount: past.amount, window: null }] })).toEqual({ allowed: true });
 expect(capDecision({ ...input, reservations: [past] })).toMatchObject({ allowed: false, period: "monthly", remaining: 5999 });
});

it("uses the bound owner calendar when partitioning a half-open spend window", () => {
 const timezone = "Fixture/Owner";
 const calendar = {
  isValidTimezone: (input: { timezone: string }) => input.timezone === timezone,
  dayParts(input: { timezone: string; now: number }) {
   expect(input.timezone).toBe(timezone);
   return { year: 2026, month: 12, day: input.now < NOW + DAY_MS ? 3 : 4 };
  },
  nextDayStart: () => NOW + DAY_MS,
 };
 const input = { ...base, timezone, calendar, cap: cap({ daily: 6001, monthly: 6001 }) };
 expect(capDecision({ ...input, candidate: exposure({ amount: 6000 }) })).toEqual({ allowed: true });
 expect(capDecision({ ...input, candidate: exposure({ amount: 6001, end: NOW + DAY_MS + 1 }) })).toEqual({
  allowed: false, period: "monthly", remaining: 6001, needed: 6002,
  message: "Workspace monthly ad-spend cap: 60.01 USD left on 2026-12; this needs 60.02 USD",
 });
});

it("limits a Monday-to-Sunday week only when a weekly cap is set", () => {
 const candidate = exposure({ amount: 6000 });
 const monday = Date.parse("2026-11-30T00:00:00Z");
 const reservations = [exposure({ amount: 8000, start: monday, end: monday + DAY_MS })];
 const input = { ...base, reservations, candidate };
 const limits = cap({ daily: 8000, monthly: 100000 });
 const weekly = ({ minorUnits }: { minorUnits: number }) => ({ ...limits, weekly: { minorUnits, currency: "USD" } });
 expect(capDecision({ ...input, cap: limits })).toEqual({ allowed: true });
 expect(capDecision({ ...input, cap: weekly({ minorUnits: 14000 }) })).toEqual({ allowed: true });
 expect(capDecision({ ...input, cap: weekly({ minorUnits: 13999 }) })).toEqual({ allowed: false, period: "weekly", remaining: 5999, needed: 6000,
  message: "Workspace weekly ad-spend cap: 59.99 USD left on the week of 2026-11-30; this needs 60.00 USD" });
});

it("ignores last month's part of the week when no weekly cap is set", () => {
 const euros = exposure({ amount: 100, start: Date.parse("2026-11-30T00:00:00Z"), end: Date.parse("2026-12-01T00:00:00Z") });
 const reservations = [{ ...euros, amount: { ...euros.amount, currency: "EUR" } }];
 const limits = cap({ daily: 8000, monthly: 100000 });
 const view = { ...base, now: NOW, reservations, cap: limits };
 expect(adSpendCapView(view)).toMatchObject({ ok: true, value: { usedToday: { minorUnits: 0 }, usedThisMonth: { minorUnits: 0 } } });
 expect(adSpendCapView({ ...view, cap: { ...limits, weekly: { minorUnits: 100, currency: "USD" } } }).ok).toBe(false);
});

it("counts a lifetime budget in full against the daily cap and says why", () => {
 const candidate = { ...exposure({ amount: 6001 }), dailyCeiling: { minorUnits: 6001, currency: "USD" }, lifetimeBudget: true as const };
 const input = { ...base, cap: cap({ daily: 6000, monthly: 20000 }), candidate };
 expect(capDecision(input)).toMatchObject({ allowed: false, period: "daily", needed: 6001,
  message: expect.stringContaining("A lifetime budget can be spent in one day, so it counts in full against the daily cap. Raise the cap or use a daily budget.") });
});

it("charges the full lifetime budget on any touched day without a separate daily ceiling", () => {
 const candidate = { ...exposure({ amount: 6000, end: NOW + 3 * DAY_MS }), lifetimeBudget: true as const };
 expect(capDecision({ ...base, cap: cap({ daily: 5999, monthly: 20000 }), candidate })).toMatchObject({
  allowed: false, period: "daily", needed: 6000, message: expect.stringContaining("A lifetime budget can be spent in one day"),
 });
});
