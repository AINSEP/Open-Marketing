import { describe, expect, it } from "vitest";
import type { CanonicalSubjectPort, WebEventRepoPort } from "../index.js";
import { createMemoryWebEventRepo, createSqlWebEventRepo } from "../index.js";
import { canonicalBatchSize, canonicalVisits } from "../src/summary.js";
import { clockFixture, context, event, sqliteFixture, touch } from "./fixtures.js";

/** Contact "merged" was folded into "survivor" after its landing was recorded. */
const subjects: CanonicalSubjectPort = { async canonical({ subjectIds }) {
  return { ok: true, value: new Map(subjectIds.map(id => [id, id === "merged" ? "survivor" : id])) };
} };

async function summary(required: { repo: WebEventRepoPort }) {
  const landings = [
    event({ eventId: "first", occurredAt: 10, anonymousId: undefined, subjectId: "survivor", properties: { utm_medium: "email" } }),
    event({ eventId: "second", occurredAt: 20, anonymousId: undefined, subjectId: "merged", properties: { utm_medium: "cpc" } }),
  ];
  for (const landing of landings) await required.repo.recordTouch({ context, event: landing, touch: touch({ event: landing, touchId: landing.eventId }) });
  return required.repo.visitSummary({ context, window: { start: 0, end: 100 } });
}

const once = { ok: true, value: { partial: false, rows: [{ channel: "Email", visitors: 1 }] } };

describe("merged contacts in the visit summary", () => {
  it("looks up only subjects in the window, in batches", async () => {
    const calls: number[] = [];
    const counting: CanonicalSubjectPort = { async canonical({ subjectIds }) {
      calls.push(subjectIds.length);
      return { ok: true, value: new Map() };
    } };
    const row = ({ subjectId, occurredAt }: { subjectId: string; occurredAt: number }) => ({ subjectId, anonymousId: null, occurredAt, channel: null });
    const events = [...Array.from({ length: 1_200 }, (_, index) => row({ subjectId: "in-" + (index % 600), occurredAt: 10 })), row({ subjectId: "outside", occurredAt: 200 })];
    await canonicalVisits({ events, context, window: { start: 0, end: 100 }, subjects: counting });
    expect(calls).toEqual([canonicalBatchSize, 100]);
  });

  it("memory counts one visitor", async () => {
    expect(await summary({ repo: createMemoryWebEventRepo(clockFixture(), { subjects }) })).toEqual(once);
  });
  it("SQLite counts one visitor", async () => {
    const fixture = sqliteFixture();
    try {
      expect(await summary({ repo: createSqlWebEventRepo({ pool: fixture.pool, clock: clockFixture().clock }, { subjects }) })).toEqual(once);
    } finally { fixture.close(); }
  });
});
