import assert from 'node:assert/strict';
import { test } from 'vitest';
// The case module itself: the scenario loader needs built packages, which the gate job does not have.
import { longChat as long } from '../e2e/hard/long-chat.mjs';

test('the long chat case runs five live cases in one conversation and allows only the halt', () => {
  assert.equal(long.id, '87-long');
  assert.ok(long.long, 'Without long, every live CLI lane would run it');
  const prompts = long.steps.filter(step => step.do === 'prompt');
  assert.ok(!long.steps.some(step => step.do === 'newChat'));
  assert.equal(long.seed.length, 0);
  const allowed = prompts.flatMap(step => step.decisions ?? []).map(({ card }) => card.arguments.tool);
  assert.deepEqual(allowed, ['om_halt_account']);
  assert.equal(long.expect.cards, 1);
  // The halt comes last, so it cannot block the earlier cases.
  assert.match(prompts.at(-2).text, /Halt all ads/);
});
