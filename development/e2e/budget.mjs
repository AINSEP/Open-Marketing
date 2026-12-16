import assert from 'node:assert/strict';

/** Hard caps for the cloud AI lane. The workflow applies the matching job timeout. */
export const caps = Object.freeze({ turns: 25, scenarioMinutes: 15, jobMinutes: 60 });

const clocks = { job: 0, scenario: 0 };

function clockName({ name }) {
  assert(name === 'job' || name === 'scenario', 'Unknown E2E clock: ' + name);
  return name;
}

/** Start one hard clock and return its deadline in epoch milliseconds. */
export function startClock({ name, minutes, now = Date.now() }) {
  assert(Number.isFinite(minutes) && minutes > 0, 'A clock needs positive minutes');
  clocks[clockName({ name })] = now + minutes * 60_000;
  return clocks[name];
}

export function stopClock({ name }) {
  clocks[clockName({ name })] = 0;
}

/** Fail a wait as soon as a started clock is out of time. */
export function assertWithinClocks({ now = Date.now() } = {}) {
  for (const [name, deadline] of Object.entries(clocks)) {
    if (!deadline || now < deadline) continue;
    const minutes = name === 'job' ? caps.jobMinutes : caps.scenarioMinutes;
    throw Object.assign(new Error('Exceeded the ' + minutes + ' minute ' + name + ' cap'), { cap: name });
  }
}

/** One model turn per recorded tool call plus the run's final reply. */
export function turnCount({ runs }) {
  return runs.reduce((total, run) => total + run.calls.length + 1, 0);
}

export function assertTurnBudget({ runs, limit = caps.turns }) {
  const turns = turnCount({ runs });
  assert(turns <= limit, 'Exceeded the ' + limit + ' turn cap (' + turns + ')');
  return turns;
}

/** Markdown table: case, result, and the first wrong step of a failure. */
export function summaryTable({ rows: entries }) {
  const cell = value => String(value ?? '').replaceAll('|', '\\|').replaceAll('\n', ' ').trim();
  const line = cells => '| ' + cells.map(cell).join(' | ') + ' |';
  return [line(['Case', 'Result', 'First wrong step']), line(['---', '---', '---']),
    ...entries.map(({ name, result, wrong }) => line([name, result, wrong]))];
}
