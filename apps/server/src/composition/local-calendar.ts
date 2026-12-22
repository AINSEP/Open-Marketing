import { toIsoDateTime, type Clock } from '@jini-ai/core/primitives';
import type { AssistantContext } from '@open-marketing/contracts';
import { isValidTimezone, localDayStart, partsInTimezone, tzWallToUtcCandidates, tzWallToUtcGapTransition } from '@jini-ai/daemon';
import type { SafetyCalendarPort } from '@open-marketing/safety';
import { z } from 'zod';

const dateOnly = z.iso.date();
type LocalDate = { year: number; month: number; day: number };

/** Bind the UTC instant to its account-local date without reading the process clock. */
export function calendarParts(required: { timezone: string; now: number }): LocalDate {
    return partsInTimezone({ timezone: required.timezone, atUtc: new Date(required.now) });
}

/** Preserve the day key used by alert evidence and accounting. */
export function dayKey({ year, month, day }: LocalDate): string {
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export type WorkspaceClock = { clock: Clock; timeZone: string };

const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

export function readWorkspaceTime({ clock, timeZone }: WorkspaceClock): NonNullable<AssistantContext['workspaceTime']> {
    const nowEpochMs = clock.nowMs();
    const localDate = dayKey(calendarParts({ timezone: timeZone, now: nowEpochMs }));
    const localWeekday = weekdays[new Date(localDate).getUTCDay()]!;
    return { nowIso: toIsoDateTime({ epochMs: nowEpochMs }), nowEpochMs, timeZone, localDate, localWeekday };
}

/** Start of the requested local date, or the transition into the following date when it was skipped. */
function dateBoundary(required: LocalDate & { timezone: string }): number | null {
    const midnight = { ...required, hour: 0, minute: 0 };
    const atUtc = tzWallToUtcCandidates(midnight)[0] ?? tzWallToUtcGapTransition(midnight);
    if (!atUtc) return null;
    return localDayStart({ timezone: required.timezone, atUtc })?.getTime() ?? null;
}

/** Interpret a date-only value as wall time in the account timezone. */
export function reportingDayStart(required: { day: string; timezone: string }): number | null {
    if (!dateOnly.safeParse(required.day).success || !isValidTimezone({ tz: required.timezone })) return null;
    const date = new Date(required.day);
    return dateBoundary({ timezone: required.timezone, year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() });
}

/** Keep overnight reservation cycles on calendar boundaries even when a local date is skipped. */
function nextDayStart(required: { now: number; timezone: string }): number {
    const { year, month, day } = calendarParts(required);
    const next = new Date(Date.UTC(year, month - 1, day + 1));
    const boundary = dateBoundary({ timezone: required.timezone, year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate() });
    if (boundary === null || boundary <= required.now) throw new RangeError('Owner calendar boundary unavailable');
    return boundary;
}

export const safetyCalendar: SafetyCalendarPort = {
    dayParts: calendarParts,
    isValidTimezone: ({ timezone }) => isValidTimezone({ tz: timezone }),
    nextDayStart,
};
