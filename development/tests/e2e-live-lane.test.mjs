import { expect, it } from 'vitest';
import { assertPromptBudget, assertTurnBudget, assertWithinClocks, caps, caseDiagnostic, laneClocks, startClock, stopClock, summaryTable, turnCount } from '../e2e/budget.mjs';
import { cliSelection } from '../e2e/cli-runtimes.mjs';
import { assertOpencodeArgs } from '../e2e/opencode-lock.mjs';

const { model } = cliSelection({ runtime: 'opencode' });

it('caps one cloud AI scenario at 25 turns', () => {
  const allowed = [{ calls: Array.from({ length: 24 }, () => ({})), text: 'done' }];
  expect(turnCount({ runs: allowed })).toBe(25);
  expect(assertTurnBudget({ runs: allowed })).toBe(25);
  expect(() => assertTurnBudget({ runs: [...allowed, { calls: [{}], text: 'more' }] }))
    .toThrow('Exceeded the 25 turn cap (27)');
});

it('fails waits at the started scenario deadline and ignores stopped clocks', () => {
  const now = 1_000;
  startClock({ name: 'scenario', minutes: caps.scenarioMinutes, now });
  try {
    expect(() => assertWithinClocks({ now: now + caps.scenarioMinutes * 60_000 - 1 })).not.toThrow();
    expect(() => assertWithinClocks({ now: now + caps.scenarioMinutes * 60_000 })).toThrow('Exceeded the 15 minute scenario cap');
  } finally { stopClock({ name: 'scenario' }); }
  expect(() => assertWithinClocks({ now: Number.MAX_SAFE_INTEGER })).not.toThrow();
});

// Root: run.mjs started the 60-minute job clock at import for every lane, so a scripted CI run past an hour failed every later case.
it('applies the AI-lane clocks only to live lanes, never to scripted CI runs', () => {
  expect(laneClocks({ options: {} })).toEqual({ job: false, scenario: false });
  expect(laneClocks({ options: { live: true } })).toEqual({ job: false, scenario: true });
  expect(laneClocks({ options: { liveCli: true } })).toEqual({ job: true, scenario: true });
});

// Root: node:test printed only "FAIL (0/1)" per case and the reasons after the last case, which a cancelled job never reaches.
it('prints a failing case reason on its own line', () => {
  expect(caseDiagnostic({ summary: 'FAIL (0/1)', details: 'step 1 (catalog): boom', fail: true })).toBe('FAIL (0/1) — step 1 (catalog): boom');
  expect(caseDiagnostic({ summary: 'PASS (1/1)', details: '', fail: false })).toBe('PASS (1/1)');
});

it('prints the job summary as case, result and first wrong step', () => {
  expect(summaryTable({ rows: [
    { name: '27 web', result: 'PASS', wrong: '' },
    { name: '29 web', result: 'FAIL', wrong: 'step 2 (prompt): a | b\nc' },
  ] })).toEqual([
    '| Case | Result | First wrong step |',
    '| --- | --- | --- |',
    '| 27 web | PASS |  |',
    '| 29 web | FAIL | step 2 (prompt): a \\| b c |',
  ]);
});

it('locks OpenCode to the exact Savant model and no extra arguments', () => {
  expect(() => assertOpencodeArgs({ argv: ['run', '--format', 'json', '-m', model] })).not.toThrow();
  expect(() => assertOpencodeArgs({ argv: ['run', '--format', 'json', '--dangerously-skip-permissions',
    '-s', 'session-1', '-m', model] })).not.toThrow();
  expect(() => assertOpencodeArgs({ argv: ['run', '--format', 'json', '-m', 'subq/another-model'] }))
    .toThrow('OpenCode did not request the exact model with no other arguments');
  expect(() => assertOpencodeArgs({ argv: ['run', '--format', 'json', '-m', model, '--agent', 'build'] }))
    .toThrow('OpenCode did not request the exact model with no other arguments');
});

it('checks focused tool use and owner-facing replies against a prompt budget', () => {
  const budget = { calls: { search_tools: 1, read_results: 1 }, replyChars: 35 };
  const run = { text: 'The campaign got 23 clicks.', calls: [{ name: 'search_tools' }, { name: 'read_results' }] };
  expect(() => assertPromptBudget({ run, budget })).not.toThrow();
  expect(() => assertPromptBudget({ run: { ...run, calls: [...run.calls, run.calls[0]] }, budget })).toThrow(/search_tools call cap/);
  expect(() => assertPromptBudget({ run: { ...run, calls: [...run.calls, run.calls[1]] }, budget })).toThrow(/read_results call cap/);
  expect(() => assertPromptBudget({ run: { ...run, text: 'x'.repeat(36) }, budget })).toThrow(/character cap/);
  expect(() => assertPromptBudget({ run: { ...run, text: 'Read operationId for details.' }, budget })).toThrow(/internal tool or argument names/);
});
