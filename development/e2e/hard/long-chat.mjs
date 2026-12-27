import assert from 'node:assert/strict';
import { adsScenarios } from './vague-ads.mjs';
import { recentRegressions } from './regressions.mjs';
import { caps } from '../budget.mjs';

/**
 * Long-context case: the compatible live cases run in one app and one conversation, so a late turn
 * carries every earlier message and tool result. To run it on its own:
 *   node development/e2e/run.mjs --surface web --runtime claude --headed --scenario 87-long
 *
 * Order matters. The account question needs a fresh chat, the campaign edit needs a single saved
 * campaign, and the halt blocks later ad work.
 *
 * The other six live cases cannot join: 26 to 30 and 80-higgs each boot the app against their own
 * fixture server, and one app has only one.
 */
const order = ['22-ads', '84-leads', '83-chart', '82-campaign', '81-halt'];

/** Each case seeds just before its own turns, so it does not see a later case's records. */
/** @param {{ parts: Array<(typeof live)[number]> }} required */
function together({ parts }) {
  return {
    id: '87-long', surfaces: ['web'], live: 'web', cli: true, hardFixture: 'dual',
    long: { turns: caps.turns * parts.length, minutes: caps.scenarioMinutes * 2 },
    why: 'One long conversation keeps following the owner after many turns and tool results.',
    guards: 'Local fixtures only. No post or spend; no approval card is expected.',
    seed: [],
    steps: parts.flatMap(part => [...part.seed, ...part.steps]),
    modelTurns: [],
    expect: {
      noPost: true,
      cards: parts.map(part => part.expect.cards ?? 0).reduce((sum, count) => sum + count, 0),
      calls: parts.flatMap(part => part.expect.calls ?? []),
      forbiddenCalls: parts.flatMap(part => part.expect.forbiddenCalls ?? []),
      forbidText: parts.flatMap(part => part.expect.forbidText ?? []),
      db: parts.flatMap(part => part.expect.db ?? []),
    },
  };
}

const live = [...adsScenarios, ...recentRegressions];
export const longChat = together({ parts: order.map(id => {
  const part = live.find(scenario => scenario.id === id);
  assert(part, 'Long chat case is missing: ' + id);
  return part;
}) });

/** Read back the durable identity so a reload that silently opens a new chat fails the stress case. */
export function assertSingleConversation({ runs, expectedPrompts }) {
  assert.equal(runs.length, expectedPrompts, 'Expected a recorded run for each long-conversation prompt');
  const conversationId = runs[0]?.conversationId;
  assert(conversationId, 'Long-conversation runs did not record a conversation');
  assert(runs.every(run => run.conversationId === conversationId), 'Long-conversation prompts used multiple chats');
}
