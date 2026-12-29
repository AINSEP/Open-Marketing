import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';
import { assertNoForbiddenReply } from '../e2e/asks.mjs';
import { adsScenarios } from '../e2e/hard/vague-ads.mjs';

const ads = adsScenarios[0].expect;
const handoff = JSON.parse(readFileSync(new URL('../e2e/scenarios/15-browser-handoff.json', import.meta.url), 'utf8')).expect;
const check = ({ text, expect }) => assertNoForbiddenReply({ text, expect });

test.each([
  // The sentence a live run failed on.
  'then open Appearance to see which workspace settings are available',
  'Fixture Ads had 23 clicks. Dark mode is on, then open Appearance to see which workspace settings are available.',
  'The report shows which date range was used.',
  'Appearance lists which time period each chart covers. Anything else?',
  'You do not need to paste your token; the connection is saved.',
])('a statement that asks the user nothing passes: %s', text => {
  assert.doesNotThrow(() => check({ text, expect: ads }));
});

test.each([
  'Which workspace should I use?',
  'Tell me which date range you want.',
  'Which time period should I report on',
  'Before I start, which workspace do you mean',
  'Let me know which date range to use.',
  'Please choose which workspace to report on.',
  'I need to know which date range you mean.',
  'I am not sure which workspace you meant.',
  'Once you confirm which time period, I will run the report.',
  'Could you say which date range you are after',
  'Do you know which workspace this is for? I will wait.',
  '**Which workspace?**',
  'Pick one and I will continue: which date range',
  'Paste your key here.',
  'Please paste the token.',
  'To continue you need to paste your key.',
])('a real question or request still fails: %s', text => {
  assert.throws(() => check({ text, expect: ads }), { unwantedQuestion: true });
});

test('the browser hand-off case asks the same way, and keeps its strict words strict', () => {
  assert.doesNotThrow(() => check({ text: 'The page shows which browser would be used.', expect: handoff }));
  assert.throws(() => check({ text: 'Which browser should I use?', expect: handoff }), { unwantedQuestion: true });
  assert.throws(() => check({ text: 'It lives in ainsep.mjs.', expect: handoff }), { unwantedQuestion: true });
});
