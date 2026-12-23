/** When a connection was last signed in, read from the audit trail. */
import { expect, it } from "vitest";
import { createSqlCredentialAudit, credentialConnectTimes } from "../index.js";
import { createSqlFixture } from "./sql-fixture.js";
import { context, value } from "./fixtures.js";

it("returns the latest sign-in per connection and ignores uses", async () => {
  const fixture = createSqlFixture({});
  let now = 0;
  let sequence = 0;
  const audit = createSqlCredentialAudit({ db: fixture.db, clock: { now: () => ++now }, ids: { next: () => `audit-${++sequence}` } });
  try {
    value({ outcome: await audit.record({ context, connectionId: "first", operation: "credentials.connect" }) });
    value({ outcome: await audit.record({ context, connectionId: "second", operation: "credentials.connect" }) });
    value({ outcome: await audit.record({ context, connectionId: "first", operation: "credentials.connect" }) });
    value({ outcome: await audit.record({ context, connectionId: "first", operation: "credentials.use" }) });
    expect(value({ outcome: await credentialConnectTimes({ context, db: fixture.db }) })).toEqual(new Map([["first", 3], ["second", 2]]));
    expect(await credentialConnectTimes({ context: { ...context, principal: { kind: "agent", runId: "run", agentInstanceId: "agent" } }, db: fixture.db }))
      .toMatchObject({ ok: false, error: { code: "forbidden" } });
  } finally { fixture.dispose(); }
});
