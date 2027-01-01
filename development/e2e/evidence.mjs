import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { logTail } from './environment.mjs';

// The fixture model reads while the server's handle is open in the same process.
// Resolve the same SQLite library so closing a reader preserves the writer's locks.
const Database = createRequire(new URL('../../apps/server/package.json', import.meta.url))('better-sqlite3');

/** @returns {Record<string, any>[]} SQLite rows vary with the evidence query. */
export function query({ db, sql, params = [], busyTimeoutMs = 1_000 }) {
  // Materialize one statement and close before the caller can await or poll again.
  const connection = new Database(db, { readonly: true, timeout: busyTimeoutMs });
  try { return connection.prepare(sql).all(...params); }
  finally { connection.close(); }
}

export function rows({ file }) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
}

// Live runs spend real money, so the harness keeps its own dollar ceiling. The app records token counts
// only; they are priced here with the installed declaration's rates, for this guard alone.
function requestMicros({ pricing, usage }) {
  if (!pricing || usage?.input === undefined || usage.output === undefined) return undefined;
  const written = usage.cacheWrite ?? {};
  const short = written['5m'] ?? 0, long = written['1h'] ?? 0, read = usage.cachedRead ?? 0;
  const parts = [[usage.input - read - short - long, pricing.inputUsdPerMTok], [usage.output, pricing.outputUsdPerMTok],
    [read, pricing.cachedInputUsdPerMTok], [short, pricing.cacheWriteUsdPerMTok?.['5m']], [long, pricing.cacheWriteUsdPerMTok?.['1h']]];
  if (parts.some(([tokens, rate]) => tokens < 0 || (tokens > 0 && rate === undefined))) return undefined;
  // Dollars per million tokens is the same number as millionths of a dollar per token.
  return Math.ceil(parts.reduce((sum, [tokens, rate]) => sum + tokens * Number(rate ?? 0), 0));
}

export function usage({ db, pricing, inFlight }) {
  if (!existsSync(db)) return { micros: 0, unpriced: 0 };
  const receipts = query({ db, sql: `SELECT i.request_id, c.evidence_json FROM om_model_usage i
    LEFT JOIN om_model_usage c ON c.request_id=i.request_id AND c.kind='completion' WHERE i.kind='intent'` });
  const total = { micros: 0, unpriced: 0 };
  for (const receipt of receipts) {
    const micros = requestMicros({ pricing, usage: JSON.parse(receipt.evidence_json ?? '{}').usage });
    if (micros !== undefined) total.micros += micros;
    else if (receipt.request_id !== inFlight) total.unpriced += 1;
  }
  return total;
}

export function runIds({ db }) {
  return query({ db, sql: 'SELECT run_id FROM om_assistant_runs' }).map(({ run_id }) => run_id);
}

export function runRecords({ db, runId }) {
  const runs = query({ db, sql: `SELECT r.*, m.content, m.position, m.run_status, a.engine, a.recovery_count
    FROM om_assistant_runs r JOIN ai_chat_messages m ON m.id=r.message_id AND m.run_id=r.run_id AND m.role='assistant'
    LEFT JOIN assistant_run_attempts a ON a.message_id=m.id
    ${runId === undefined ? '' : 'WHERE r.run_id=?'} ORDER BY m.created_at,m.position`,
    params: runId === undefined ? [] : [runId] });
  return runs.map(run => ({
    id: run.run_id, status: run.status, messageStatus: run.run_status, text: run.content,
    engine: run.engine, recoveries: run.recovery_count, conversationId: run.conversation_id,
    ...runEvents({ db, run }),
  }));
}

function runEvents({ db, run }) {
  const events = query({ db, sql: 'SELECT data FROM jini_event_log_entries WHERE run_id=? ORDER BY cursor',
    params: [run.run_id] }).map(row => JSON.parse(row.data));
  const results = new Map(events.filter(event => event.payload?.type === 'tool_result')
    .map(event => [event.payload.operationId, event.payload.result]));
  const calls = events.filter(event => event.payload?.type === 'tool_requested').map(({ payload: { call } }) => ({
    ...call, result: results.get(call.operationId), receipt: operation({ db, run, operationId: call.operationId }),
  }));
  const cards = events.filter(event => event.payload?.type === 'confirmation').map(event => event.payload.card);
  const guidance = [...new Set(events.flatMap(({ payload }) => payload?.type === 'agent_plugins' ? payload.plugins.map(({ id }) => id) : []))];
  return { calls, cards, events, guidance };
}

function operation({ db, run, operationId }) {
  const [row] = query({ db, sql: `SELECT json_extract(payload,'$.state.status') AS status, card_id FROM server_tool_operations
    WHERE owner_id=? AND workspace_id=? AND operation_id=? AND json_extract(payload,'$.context.runId')=?`,
  params: [run.owner_id, run.workspace_id, operationId, run.run_id] });
  return row;
}

export function matches({ value, expected }) {
  if (Array.isArray(expected)) return Array.isArray(value) && expected.length === value.length &&
    expected.every((entry, index) => matches({ value: value[index], expected: entry }));
  if (expected && typeof expected === 'object') return !!value &&
    Object.entries(expected).every(([key, entry]) => matches({ value: value[key], expected: entry }));
  return Object.is(value, expected);
}

/** The engine runs the calls of one model step side by side, so they are recorded in any order. Put each step's calls back
 * in the order the script gave. Steps keep their own order, and a step with a missing or other call stays as recorded.
 * @param {{ calls: any[], turns?: { calls?: { name: string, input: any }[] }[] }} required */
export function inScriptOrder({ calls, turns = [] }) {
  const rest = [...calls];
  const ordered = turns.flatMap(({ calls: scripted = [] }) => stepOrder({ ran: rest.splice(0, scripted.length), scripted }));
  return [...ordered, ...rest];
}

function stepOrder({ ran, scripted }) {
  const left = [...ran];
  const ordered = [];
  for (const { name, input } of scripted) {
    const target = input?.toolId === undefined ? { name, input } : { name: input.toolId, input: input.input };
    const exact = left.findIndex(({ ...call }) => matches({ value: call, expected: target }));
    const index = exact >= 0 ? exact : left.findIndex(({ name: called }) => called === target.name);
    if (index < 0) return ran;
    ordered.push(...left.splice(index, 1));
  }
  return ordered;
}

export function assertCalls({ calls, expected }) {
  let cursor = 0;
  for (const wanted of expected) {
    const index = calls.slice(cursor).findIndex(({ ...call }) => matches({ value: call, expected: wanted }));
    assert(index >= 0, 'Missing ordered tool evidence for ' + (wanted.name ?? 'plugin guidance'));
    cursor += index + 1;
  }
}

/** Follow property names from a value; undefined when any step is missing. */
export function dig({ value, keys }) {
  let current = value;
  for (const key of keys) current = current?.[key];
  return current;
}

function runSummary({ id, status, messageStatus, engine, recoveries, calls, cards, events, guidance, text, conversationId }) {
  return { id, status, messageStatus, engine, recoveries, guidance, conversationId, text: String(text ?? '').slice(0, 600),
    calls: calls.map(({ name, operationId, input, result, receipt }) => ({ name, operationId, input: JSON.stringify(input)?.slice(0, 1200), result: result?.status, errorCode: result?.error?.code, errorMessage: result?.error?.message?.slice(0, 220), receipt: receipt?.status,
      ...(name === 'assistant_render_ui' ? { ui: renderedUi({ input }) } : {}) })),
    cards: cards.map(({ cardId, operationId, classification, allowedChoices }) => ({ cardId, operationId, classification, allowedChoices })),
    eventKinds: events.map(({ kind }) => kind) };
}

/** Component types and data rows of a rendered UI, bounded, so a failed chart check can be read from evidence. */
function renderedUi({ input }) {
  const components = Array.isArray(input?.components) ? input.components : [];
  return JSON.stringify(components.map(({ component, data }) => ({ component, data }))).slice(0, 1200);
}

export async function saveEvidence({ directory, db, cli, observations, runs, contacts, faults, spend, checkpoints, refusals, capture }) {
  const jobs = db && existsSync(db) ? query({ db, sql: 'SELECT id, operation, state, idempotency_key FROM job ORDER BY rowid' }) : [];
  const evidence = { cli, jobs, observations, runs: runs.map(runSummary), contacts, faults, usage: spend, checkpoints, refusals };
  await writeFile(join(directory, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
  await writeFile(join(directory, 'transcript.md'), transcript({ runs }));
  if (capture?.turns.length) await writeFile(join(directory, 'replay.json'), JSON.stringify(capture, null, 2) + '\n');
}

/** The saved chat text and tool outcomes, readable without opening evidence.json. */
export function transcript({ runs }) {
  const lines = ['# Assistant transcript', ''];
  for (const run of runs) {
    lines.push('## Run ' + run.id + ' (' + run.status + ')', '');
    if (run.text) lines.push(String(run.text).trim(), '');
    for (const call of run.calls) lines.push('- ' + call.name + ' → ' +
      (call.result?.status ?? 'pending') + (call.receipt?.status ? ' (receipt ' + call.receipt.status + ')' : ''));
    if (run.calls.length) lines.push('');
  }
  return lines.join('\n');
}

/** Retain the server's last lines before the test-owned state and its logs are removed. */
export async function keepServerLog({ isolated, session, destination, redact }) {
  const text = await logTail({ path: session?.serverLog ?? isolated.log, lines: 400 });
  if (text) await writeFile(join(destination, 'server.log'), redact({ text }) + '\n', { mode: 0o600 });
}
