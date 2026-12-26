import type { EffectEnvelope, Money, Outcome } from "@open-marketing/contracts";
import type { AdSpendCap, AdSpendCapView } from "./types.js";
import type { SafetyCalendarPort } from "./ports.js";
import type { ReservationRecord } from "./state.js";
import { localDay, validTimezone } from "./state.js";
import { failure, success } from "./rules.js";

const DAY_MS = 86_400_000;
const LAST_DATE_MS = 8_640_000_000_000_000;
type Exposure = NonNullable<EffectEnvelope["moneyExposure"]>;
type Reservations = readonly (Pick<ReservationRecord, "amount" | "window"> & Partial<Pick<ReservationRecord, "request">>)[];
type Calendar = { timezone: string; calendar?: SafetyCalendarPort };
type Accounting = Calendar & { reservations: Reservations; now: number };
type DayRange = { first: number; last: number };
type Flight = DayRange & { share: bigint; ceiling?: bigint; currency: string };
type Period = "daily" | "weekly" | "monthly";
type Denial = { allowed: false; period: Period; remaining: number; needed: number; message: string };

/** Project onto local date ordinals so DST hours do not change the count of calendar days. */
function dayAt(required: Calendar & { now: number }): number {
 const [year, month, day] = localDay(required).slice(required.timezone.length + 1).split("-").map(Number);
 return Date.UTC(year, month - 1, day) / DAY_MS;
}

function monthAt(required: { day: number }): DayRange {
 const date = new Date(required.day * DAY_MS);
 const next = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
 return { first: required.day - date.getUTCDate() + 1, last: Number.isFinite(next) ? next / DAY_MS - 1 : LAST_DATE_MS / DAY_MS };
}

/** Monday to Sunday. Day ordinal 0 (1970-01-01) was a Thursday. */
export function weekAt(required: { day: number }): DayRange {
 const first = required.day - ((((required.day + 3) % 7) + 7) % 7);
 return { first, last: first + 6 };
}

/** Flights are half-open. Lifetime budgets can spend the full amount on any day; other flights use an evidenced daily ceiling or the legacy elapsed-day share. */
function flightFor(required: Calendar & { exposure: Exposure }): Flight | null {
 const { start, end } = required.exposure.window;
 if (start < 0 || end <= start || end - 1 > LAST_DATE_MS) return null;
 const first = dayAt({ ...required, now: start });
 const last = dayAt({ ...required, now: end - 1 });
 if (!Number.isFinite(first) || !Number.isFinite(last)) return null;
 const { amount, dailyCeiling, lifetimeBudget } = required.exposure;
 const days = Math.max(1, Math.ceil((end - start) / DAY_MS));
 const daily = lifetimeBudget ? amount.minorUnits : dailyCeiling?.minorUnits;
 return { first: Math.min(first, last), last: Math.max(first, last), share: BigInt(daily ?? Math.ceil(amount.minorUnits / days)),
  ceiling: daily === undefined ? undefined : BigInt(amount.minorUnits), currency: amount.currency };
}

function reservedFlights(required: Calendar & { reservations: Reservations }): Flight[] | null {
 const flights: Flight[] = [];
 for (const { amount, window, request } of required.reservations) {
  if (!amount || !window) continue;
  const flight = flightFor({ timezone: required.timezone, calendar: required.calendar, exposure: { ...request?.envelope.moneyExposure, amount, window } });
  if (!flight) return null;
  flights.push(flight);
 }
 return flights;
}

function overlapDays(required: { flight: DayRange; range: DayRange }): number {
 const { flight, range } = required;
 return Math.max(0, Math.min(flight.last, range.last) - Math.max(flight.first, range.first) + 1);
}

function periodExposure({ flight, days }: { flight: Flight; days: number }): bigint {
 const amount = flight.share * BigInt(days);
 return flight.ceiling !== undefined && amount > flight.ceiling ? flight.ceiling : amount;
}

function reservedUsage(required: { flights: readonly Flight[]; range: DayRange; currency: string }): bigint | null {
 let used = 0n;
 for (const flight of required.flights) {
  const days = overlapDays({ flight, range: required.range });
  if (days === 0) continue;
  if (flight.currency !== required.currency) return null;
  used += periodExposure({ flight, days });
 }
 return used;
}

function formatAmount(required: { amount: bigint; currency: string }): string {
 const digits = new Intl.NumberFormat("en", { style: "currency", currency: required.currency }).resolvedOptions().maximumFractionDigits ?? 2;
 const unit = 10n ** BigInt(digits);
 const fraction = digits === 0 ? "" : `.${String(required.amount % unit).padStart(digits, "0")}`;
 return `${required.amount / unit}${fraction} ${required.currency}`;
}

function checkPeriod(required: { flights: readonly Flight[]; candidate: Flight; range: DayRange; limit: Money; period: Period }): Denial | null {
 const { flights, candidate, range, limit, period } = required;
 const currency = limit.currency;
 const needed = periodExposure({ flight: candidate, days: overlapDays({ flight: candidate, range }) });
 const used = reservedUsage({ flights, range, currency });
 const room = BigInt(limit.minorUnits) - (used ?? 0n);
 if (used !== null && needed <= room) return null;
 const date = new Date(range.first * DAY_MS).toISOString().split("T")[0];
 const label = { daily: date, weekly: `the week of ${date}`, monthly: date.slice(0, -3) }[period];
 const prefix = `Workspace ${period} ad-spend cap`;
 if (used === null) return { allowed: false, period, remaining: 0, needed: Number(needed), message: `${prefix}: currency mismatch on ${label}` };
 const remaining = room < 0n ? 0n : room;
 return { allowed: false, period, remaining: Number(remaining), needed: Number(needed), message: `${prefix}: ${formatAmount({ amount: remaining, currency })} left on ${label}; this needs ${formatAmount({ amount: needed, currency })}` };
}

function mixedCurrency({ cap, candidate }: { cap: AdSpendCap; candidate: Exposure }): boolean {
 return [candidate.amount, cap.monthly, cap.weekly ?? cap.daily].some(amount => amount.currency !== cap.daily.currency);
}

/** v1 counts only OM reservations, including unknown outcomes through their full windows.
 * Vendor-reported and outside-OM spend is excluded. Admission tests the full candidate window.
 */
export function capDecision(required: Accounting & { cap: AdSpendCap | null; candidate: Exposure | null }): { allowed: true } | Denial {
 const { cap, candidate, timezone } = required;
 if (!cap || !candidate) return { allowed: true };
 const denied = { allowed: false, period: "daily", remaining: 0, needed: candidate.amount.minorUnits } as const;
 const prefix = "Workspace daily ad-spend cap";
 if (mixedCurrency({ cap, candidate })) return { ...denied, message: `${prefix}: currency mismatch` };
 if (!validTimezone(required)) return { ...denied, message: `${prefix}: invalid owner timezone` };
 if (candidate.window.end - candidate.window.start > 400 * DAY_MS) return { ...denied, message: `${prefix}: flight exceeds 400 days` };
 const flight = flightFor({ exposure: candidate, timezone, calendar: required.calendar });
 const flights = reservedFlights(required);
 if (!flight || !flights) return { ...denied, message: `${prefix}: invalid flight window` };
 return explainLifetime({ decision: checkFlight({ cap, flight, flights }), candidate });
}

/** Meta and similar platforms may spend a whole lifetime budget in one day, so say why the total counts. */
function explainLifetime(required: { decision: { allowed: true } | Denial; candidate: Exposure }): { allowed: true } | Denial {
 const { decision, candidate } = required;
 if (decision.allowed || !candidate.lifetimeBudget) return decision;
 return { ...decision, message: `${decision.message}. A lifetime budget can be spent in one day, so it counts in full against the ${decision.period} cap. Raise the cap or use a daily budget.` };
}

function checkFlight(required: { cap: AdSpendCap; flight: Flight; flights: readonly Flight[] }): { allowed: true } | Denial {
 const { cap, flight, flights } = required;
 for (let day = flight.first; day <= flight.last; day++) {
  const denial = checkPeriod({ flights, candidate: flight, range: { first: day, last: day }, limit: cap.daily, period: "daily" });
  if (denial) return denial;
 }
 const weekly = cap.weekly && checkRanges({ flight, flights, rangeAt: weekAt, limit: cap.weekly, period: "weekly" });
 return weekly || checkRanges({ flight, flights, rangeAt: monthAt, limit: cap.monthly, period: "monthly" }) || { allowed: true };
}

/** Every calendar week or month the flight touches must have room. */
function checkRanges(required: { flight: Flight; flights: readonly Flight[]; rangeAt(input: { day: number }): DayRange; limit: Money; period: Period }): Denial | null {
 const { flight, flights, rangeAt, limit, period } = required;
 for (let day = flight.first; day <= flight.last;) {
  const range = rangeAt({ day });
  const denial = checkPeriod({ flights, candidate: flight, range, limit, period });
  if (denial) return denial;
  day = range.last + 1;
 }
 return null;
}

export function adSpendCapView(required: Accounting & { cap: AdSpendCap | null }): Outcome<AdSpendCapView | null> {
 const { cap, now } = required;
 if (!cap) return success({ value: null });
 if (!validTimezone(required) || !Number.isFinite(new Date(now).getTime())) return failure({ code: "unavailable", message: "Ad-spend calendar unavailable" });
 const day = dayAt(required);
 const flights = reservedFlights(required);
 if (!flights || !Number.isFinite(day)) return failure({ code: "unavailable", message: "Ad-spend calendar unavailable" });
 const currency = cap.daily.currency;
 const today = reservedUsage({ flights, currency, range: { first: day, last: day } });
 /* A week can reach into last month, so it is only counted when a weekly cap is set. */
 const thisWeek = cap.weekly ? reservedUsage({ flights, currency, range: weekAt({ day }) }) : 0n;
 const thisMonth = reservedUsage({ flights, currency, range: monthAt({ day }) });
 if (today === null || thisWeek === null || thisMonth === null) return failure({ code: "unavailable", message: "Ad-spend reservations use a different currency" });
 if ([today, thisWeek, thisMonth].some(used => !Number.isSafeInteger(Number(used)))) return failure({ code: "unavailable", message: "Ad-spend usage exceeds the supported amount" });
 return success({ value: { ...cap, usedToday: { currency, minorUnits: Number(today) },
  ...(cap.weekly ? { usedThisWeek: { currency, minorUnits: Number(thisWeek) } } : {}), usedThisMonth: { currency, minorUnits: Number(thisMonth) } } });
}
