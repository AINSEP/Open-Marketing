import { expect, it } from 'vitest';
import { context, createHarness, generationRequest, unwrap } from '../fixtures.js';

it('does not update a safety state row when settlement evidence is replayed', async () => {
 const harness = createHarness({ backend: 'sql' });
 try {
  const request = generationRequest().generation;
  const reservation = unwrap({ outcome: await harness.repo.reserveGeneration({ context, ...request, expectedKind: 'normal_write', expectedRevision: 0 }) });
  const settlement = { reservationId: reservation.reservationId, observationId: 'charge', actual: { minorUnits: 500, currency: 'USD' as const } };
  unwrap({ outcome: await harness.repo.settleGeneration({ context, settlement }) });
  const rows = harness.sqlite!.db.prepare('SELECT version, payload FROM safety_state');
  const beforeReplay = rows.all();
  expect(beforeReplay).toHaveLength(1);
  unwrap({ outcome: await harness.repo.settleGeneration({ context, settlement }) });
  expect(rows.all()).toEqual(beforeReplay);
  unwrap({ outcome: await harness.repo.getGenerationAllowance({ context }) });
  expect(rows.all()).toEqual(beforeReplay);
 } finally { harness.close(); }
});
