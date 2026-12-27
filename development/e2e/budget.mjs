import assert from 'node:assert/strict';

/** Hard caps for the cloud AI lane. The workflow applies the matching job timeout. */
export const caps = Object.freeze({ turns: 25, scenarioMinutes: 15, jobMinutes: 60 });

const clocks = { job: 0, scenario: 0 };
const clockMinutes = { job: 0, scenario: 0 };

function clockName({ name }) {
  assert(name === 'job' || name === 'scenario', 'Unknown E2E clock: ' + name);
  return name;
}

/** Which hard clocks a lane runs under: the job cap matches the OpenCode lane's 60-minute workflow timeout,
 * the scenario cap covers both live lanes. Scripted CI runs have their own workflow timeout and no clocks. */
export function laneClocks({ options }) {
  return { job: !!options.liveCli, scenario: !!(options.live || options.liveCli) };
}

/** Start one hard clock and return its deadline in epoch milliseconds. */
export function startClock({ name, minutes, now = Date.now() }) {
  assert(Number.isFinite(minutes) && minutes > 0, 'A clock needs positive minutes');
  clocks[clockName({ name })] = now + minutes * 60_000;
  clockMinutes[name] = minutes;
  return clocks[name];
}

export function stopClock({ name }) {
  clocks[clockName({ name })] = 0;
}

/** Fail a wait as soon as a started clock is out of time. */
export function assertWithinClocks({ now = Date.now() } = {}) {
  for (const [name, deadline] of Object.entries(clocks)) {
    if (!deadline || now < deadline) continue;
    const minutes = clockMinutes[name];
    throw Object.assign(new Error('Exceeded the ' + minutes + ' minute ' + name + ' cap'), { cap: name });
  }
}

/** One model turn per recorded tool call plus the run's final reply. */
export function turnCount({ runs }) {
  let total = 0;
  for (const run of runs) total += run.calls.length + 1;
  return total;
}

export function assertTurnBudget({ runs, limit = caps.turns }) {
  const turns = turnCount({ runs });
  assert(turns <= limit, 'Exceeded the ' + limit + ' turn cap (' + turns + ')');
  return turns;
}

/** Check per-prompt budgets against observed tool requests and the final user-visible reply. */
export function assertPromptBudget({ run, budget }) {
  for (const [name, maximum] of Object.entries(budget.calls)) {
    const count = run.calls.filter(call => call.name === name).length;
    assert(count <= maximum, 'Exceeded the ' + name + ' call cap (' + count + '/' + maximum + ')');
  }
  const length = run.text.trim().length;
  assert(length <= budget.replyChars, 'Reply exceeded the character cap (' + length + '/' + budget.replyChars + ')');
  assert(!/\b(?:search_tools|describe_tool|inputSchema|operationId|toolId|connectionId|accountId)\b/i.test(run.text),
    'Reply exposed internal tool or argument names');
}

/** The per-case line node:test prints at once; a failing case carries its first reasons there. */
export function caseDiagnostic({ summary, details, fail }) {
  return fail && details ? summary + ' — ' + details : summary;
}

/** Markdown table: case, result, and the first wrong step of a failure. */
export function summaryTable({ rows: entries }) {
  const lines = [tableLine({ cells: ['Case', 'Result', 'First wrong step'] }), tableLine({ cells: ['---', '---', '---'] })];
  for (const { name, result, wrong } of entries) lines.push(tableLine({ cells: [name, result, wrong] }));
  return lines;
}

function tableCell({ value }) {
  return String(value ?? '').replaceAll('|', '\\|').replaceAll('\n', ' ').trim();
}

function tableLine({ cells }) {
  const parts = [];
  for (const value of cells) parts.push(tableCell({ value }));
  return '| ' + parts.join(' | ') + ' |';
}
