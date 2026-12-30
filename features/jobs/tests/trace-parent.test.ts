import { describe, expect, it } from "vitest";
import { createSqlJobRepo, withEnqueueTraceparent } from "../index.js";
import { clockFixture, context, idsFixture, job, policy } from "./fixtures.js";
import { sqliteFixture } from "./sql-fixture.js";

const traceparent = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";

async function claimedAfter(required: { read?: () => string | undefined }) {
    const fixture = sqliteFixture({});
    try {
        const repo = createSqlJobRepo({ database: fixture.database, clock: clockFixture({}), ids: idsFixture({}), retryPolicy: policy });
        const enqueue = () => repo.enqueue({ context, job });
        await (required.read ? withEnqueueTraceparent({ read: required.read, work: enqueue }) : enqueue());
        const claimed = await repo.claim({ worker: { workerId: "worker" } });
        if (!claimed.ok || !claimed.value) throw new Error("Expected a due job");
        return claimed.value;
    } finally { fixture.close(); }
}

describe("the trace a queued job continues", () => {
    it("is stored with the job and kept out of the handler's context", async () => {
        const claimed = await claimedAfter({ read: () => traceparent });
        expect(claimed.lease.traceparent).toBe(traceparent);
        expect(claimed.context).toEqual(context);
        expect(claimed.lease.context).toEqual(context);
    });

    it("is absent without a reader, with a broken value, or when the reader fails", async () => {
        for (const read of [undefined, () => "not-a-trace", () => { throw new Error("no tracer"); }]) {
            const claimed = await claimedAfter({ read });
            expect(claimed.lease.traceparent).toBeUndefined();
            expect(claimed.context).toEqual(context);
        }
    });
});
