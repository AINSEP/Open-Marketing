import { expect, it } from "vitest";
import fc from "fast-check";
import { context, createHarness, generationRequest, unwrap } from "../fixtures.js";
for (const backend of ["memory", "sql"] as const) {
 it(`${backend}: concurrent bounded generations conserve allowance across arbitrary amounts`, async () => {
  await fc.assert(fc.asyncProperty(fc.record({ amounts: fc.array(fc.integer({ min: 1, max: 1200 }), { minLength: 1, maxLength: 12 }) }), async ({ amounts }) => {
   const harness = createHarness({ backend });
   try {
    const requests = amounts.map((amount, index) => generationRequest({ operationId: `generation-${index}`, amount }).generation);
    const requested = new Map(requests.map((request, index) => [request.request.operationId, amounts[index]]));
    const outcomes = await Promise.all(requests.map(request => harness.repo.reserveGeneration({ context, ...request, expectedKind: "normal_write", expectedRevision: 0 })));
    const reserved = outcomes.filter(outcome => outcome.ok).map(outcome => unwrap({ outcome }));
    let total = 0;
    for (const record of reserved) {
     const amount = requested.get(record.operationId);
     if (amount === undefined) throw new Error('Reservation has an unknown or duplicate operation ID');
     expect(record.amount.minorUnits).toBe(amount);
     total += amount;
     requested.delete(record.operationId);
    }
    expect(total).toBeLessThanOrEqual(1000);
    if (amounts.reduce((sum, amount) => sum + amount, 0) <= 1000) expect(reserved).toHaveLength(amounts.length);
   } finally {
    harness.close();
   }
  }), { seed: 8008, numRuns: 30 });
 });
}
