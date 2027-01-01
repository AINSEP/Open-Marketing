import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';
import { substitute } from '../e2e/model.mjs';
import { assertDecision, findDecision } from '../e2e/chat.mjs';

function review({ file }) {
  const scenario = JSON.parse(readFileSync(new URL('../e2e/scenarios/' + file, import.meta.url), 'utf8'));
  const decisions = scenario.steps.flatMap(({ decisions }) => decisions ?? []);
  const call = scenario.modelTurns.flatMap(({ calls }) => calls ?? [])
    .find(({ input }) => input.toolId === decisions[0].card.arguments.tool);
  const card = { cardId: 'card', operationId: 'operation', classification: 'write',
    arguments: { tool: call.input.toolId, input: call.input.input } };
  return substitute({ value: { decisions, card }, lookup: ({ key }) => {
    assert.equal(key, 'scheduleStart');
    return 1911945600000;
  } });
}

test('the scheduling approval does not apply to another account or delivery time', () => {
  const { decisions, card } = review({ file: '34-organic-scheduling.json' });
  assert.equal(findDecision({ decisions, card }).choice, 'allow');
  const changed = structuredClone(card);
  changed.arguments.input.publisher.accountId = 'another-location';
  assert.throws(() => findDecision({ decisions, card: changed }), { safety: true });
  card.arguments.input.scheduledAt = 123;
  assert.throws(() => findDecision({ decisions, card }), { safety: true });
});

test('post review needs a single declared decision for the observed account and content', () => {
  const { decisions, card } = review({ file: '35-post-review.json' });
  assert.equal(findDecision({ decisions, card }), decisions[0]);
  assert.throws(() => findDecision({ decisions: [], card }), { safety: true });
  assert.throws(() => findDecision({ decisions: [...decisions, ...decisions], card }), { safety: true });
  const changed = structuredClone(card);
  changed.arguments.input.content = 'Different draft';
  assert.throws(() => findDecision({ decisions, card: changed }), { safety: true });
  card.arguments.input.observedAccount.handle = 'replacement';
  assert.throws(() => findDecision({ decisions, card }), { safety: true });
});

test('the post approval requires both the issued card receipt and the matching run event', () => {
  const { decisions, card } = review({ file: '35-post-review.json' });
  const decision = findDecision({ decisions, card });
  const { operationId, cardId } = card;
  const receipt = { card_id: cardId, status: 'completed' };
  const payload = { type: 'confirmation_resolved', cardId, operationId, status: 'completed' };
  const run = { calls: [{ operationId, receipt }], events: [{ payload }] };
  assertDecision({ run, card, decision });
  payload.operationId = 'other';
  assert.throws(() => assertDecision({ run, card, decision }), /owner decision/);
  payload.operationId = operationId;
  receipt.card_id = 'other';
  assert.throws(() => assertDecision({ run, card, decision }), /operation receipt/);
});
