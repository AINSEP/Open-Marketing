import { expect, it } from "vitest";
import { createMemoryWebEventRepo, createSqlWebEventRepo } from "../index.js";
import { clockFixture, context, event, sqliteFixture, touch } from "./fixtures.js";

const unavailable = { ok: false, error: { code: "unavailable", message: "Web-events operation unavailable", retryable: true } } as const;
const subjectId = "subject";
const read = { context, subjectId, window: { start: 0, end: 1000 }, limit: 10 };

it("keeps a failed receipt clock out of memory storage and accepts the same landing on retry", async () => {
  const { clock, time } = clockFixture();
  const repo = createMemoryWebEventRepo({ clock });
  const landing = event({ subjectId });
  const projected = touch({ event: landing });
  const input = { context, event: landing, touch: projected };
  time.now = -1;
  expect(await repo.recordTouch(input)).toEqual(unavailable);
  expect(await repo.touchesFor(read)).toEqual({ ok: true, value: [] });
  time.now = 1000;
  expect(await repo.recordTouch(input)).toEqual({ ok: true, value: projected });
  expect(await repo.touchesFor(read)).toEqual({ ok: true, value: [projected] });
});

it("withholds the whole SQLite attribution page when an indexed cursor disagrees with its envelope", async () => {
  const fixture = sqliteFixture();
  try {
    const { clock } = clockFixture();
    const repo = createSqlWebEventRepo({ ...fixture, clock });
    const landing = event({ subjectId });
    const projected = touch({ event: landing });
    expect(await repo.recordTouch({ context, event: landing, touch: projected })).toEqual({ ok: true, value: projected });
    fixture.db.prepare("UPDATE web_event SET cursor = 22 WHERE owner_id = ? AND workspace_id = ? AND event_id = ?")
      .run(context.scope.ownerId, context.scope.workspaceId, landing.eventId);
    expect(await repo.touchesFor(read)).toEqual(unavailable);
  } finally { fixture.close(); }
});
