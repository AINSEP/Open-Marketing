import { describe, expect, it, vi } from 'vitest';
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cliSessionSchema } from '@open-marketing/contracts';
import { cliFixture } from './support/cli.js';

const sessionRef = '019eef4f-7409-7c82-bebe-30504eed3959';
const replacementRef = '019eef4f-7409-7c82-bebe-30504eed3960';
const history = [{ id: 'old', role: 'assistant', text: 'History already held by the native session.' }];
const screen = { page: 'media-library', tab: 'library' } as const;
type Fixture = Awaited<ReturnType<typeof cliFixture>>;

function receipt(required: { fixture: Fixture }) {
 const payload = required.fixture.publications.at(-1)?.payload as { cliSession?: unknown } | undefined;
 return cliSessionSchema.parse(payload?.cliSession);
}

async function priorSession(required: { runtimeId?: string } = {}) {
 const f = await cliFixture({ adapter: 'structural', runtimeId: required.runtimeId });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  await f.emitText({ text: 'First reply' });
  await f.finish({ sessionRef }); await f.ended;
  return receipt({ fixture: f });
 } finally { await f.close(); }
}

describe('native resume', () => {
 it('keeps Codex rollouts and the index in the OM profile while resuming through fresh run homes', async () => {
  const first = await cliFixture({ adapter: 'jini' });
  const next = await cliFixture({ adapter: 'jini', cwd: first.root, home: first.home, store: first.store });
  try {
   const source = join(first.home, '.codex');
   await writeFile(join(source, 'auth.json'), '{}');
   for (const name of ['state_5.sqlite', 'history.jsonl', 'session_index.jsonl', 'thread-writer-locks']) {
    await writeFile(join(source, name), 'operator state');
   }
   await first.runtime.startRun({ ...first.request, screen });
   await first.entered;
   const firstHome = first.launches[0].env.CODEX_HOME!;
   const indexOverride = 'sqlite_home=' + JSON.stringify(join(first.store, 'sqlite'));
   expect(first.launches[0].argv).toContain(indexOverride);
   for (const name of ['sessions', 'archived_sessions']) {
    expect(await realpath(join(firstHome, name))).toBe(await realpath(join(first.store, name)));
   }
   expect(await realpath(join(firstHome, 'auth.json'))).toBe(await realpath(join(source, 'auth.json')));
   const stagedNames = await readdir(firstHome);
   for (const name of ['state_5.sqlite', 'history.jsonl', 'session_index.jsonl', 'thread-writer-locks']) expect(stagedNames).not.toContain(name);
   const rollout = 'rollout-' + sessionRef + '.jsonl';
   await writeFile(join(firstHome, 'sessions', rollout), 'offline rollout');
   first.child.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: sessionRef }) + '\n');
   await first.emitText({ text: 'First reply' });
   await first.finish(); await first.ended;
   const prior = receipt({ fixture: first });
   expect(prior.sessionRef).toBe(sessionRef);
   await vi.waitFor(async () => expect((await readdir(firstHome)).sort()).toEqual(['archived_sessions', 'sessions']));
   expect(await readFile(join(first.store, 'sessions', rollout), 'utf8')).toBe('offline rollout');
   await expect(readFile(join(source, 'sessions', rollout))).rejects.toMatchObject({ code: 'ENOENT' });
   Object.assign(next.context, { cliSession: prior, messages: history });
   await next.runtime.startRun({ ...next.request, screen });
   await next.entered;
   expect(next.launches[0].argv.slice(0, 2)).toEqual(['exec', 'resume']);
   expect(next.launches[0].argv).toContain(indexOverride);
   expect(next.launches[0].argv).toContain(sessionRef);
   const nextHome = next.launches[0].env.CODEX_HOME!;
   expect(nextHome).not.toBe(firstHome);
   expect(await readFile(join(nextHome, 'sessions', rollout), 'utf8')).toBe('offline rollout');
   await vi.waitFor(() => expect(next.prompts.join('')).toContain('user: ' + next.request.prompt));
   expect(next.prompts.join('')).not.toMatch(/History already held|Use OM tools|Studio screen context/);
   expect(next.prompts.join('')).toContain('Charts and tables you draw appear inline in chat.');
   expect(next.prompts.join('')).toContain('Say a chart or table is visible only after the tool confirms it rendered.');
   const inventory = await next.cli.inventory({});
   expect(inventory).toMatchObject({ ok: true, value: { launches: [{ argv: expect.arrayContaining(['[native session]']) }] } });
   expect(JSON.stringify(inventory)).not.toContain(first.store);
   await next.emitText({ text: 'Next reply' });
   await next.finish(); await next.ended;
   expect(next.publications.at(-1)?.kind).toBe('ended');
  } finally { await next.close(); await first.close(); }
 });

 it('seeds one fresh Codex turn when the saved thread exists only in the operator store, then resumes the replacement', async () => {
  const switched = await cliFixture({ adapter: 'jini' });
  const next = await cliFixture({ adapter: 'jini', cwd: switched.root, home: switched.home, store: switched.store });
  try {
   const oldSessions = join(switched.home, '.codex', 'sessions');
   const oldRollout = 'rollout-' + sessionRef + '.jsonl';
   await mkdir(oldSessions);
   await writeFile(join(oldSessions, oldRollout), 'legacy rollout');
   Object.assign(switched.context, { cliSession: await priorSession(), messages: history });
   await switched.runtime.startRun(switched.request);
   await switched.entered;
   const resume = switched.launches[0];
   expect(resume.argv).toContain(sessionRef);
   await expect(readFile(join(resume.env.CODEX_HOME!, 'sessions', oldRollout))).rejects.toMatchObject({ code: 'ENOENT' });
   await vi.waitFor(() => expect(switched.prompts.join('')).toContain(switched.request.prompt));
   expect(switched.prompts.join('')).not.toContain(history[0].text);
   await switched.finish({ code: 1 });

   await vi.waitFor(() => expect(switched.launches).toHaveLength(2));
   const fresh = switched.launches[1];
   expect(fresh.argv).not.toContain('resume');
   expect(fresh.argv).not.toContain(sessionRef);
   await vi.waitFor(() => expect(switched.prompts.join('')).toContain(history[0].text));
   const replacementRollout = 'rollout-' + replacementRef + '.jsonl';
   await writeFile(join(fresh.env.CODEX_HOME!, 'sessions', replacementRollout), 'replacement rollout');
   switched.child.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: replacementRef }) + '\n');
   await switched.emitText({ text: 'Fresh reply' });
   await switched.finish(); await switched.ended;
   expect(switched.launches).toHaveLength(2);

   const replacement = receipt({ fixture: switched });
   expect(replacement.sessionRef).toBe(replacementRef);
   Object.assign(next.context, { cliSession: replacement, messages: history });
   await next.runtime.startRun(next.request); await next.entered;
   expect(next.launches[0].argv).toEqual(expect.arrayContaining(['resume', replacementRef]));
   expect(await readFile(join(next.launches[0].env.CODEX_HOME!, 'sessions', replacementRollout), 'utf8')).toBe('replacement rollout');
   await vi.waitFor(() => expect(next.prompts.join('')).toContain(next.request.prompt));
   expect(next.prompts.join('')).not.toContain(history[0].text);
   await next.emitText({ text: 'Resumed reply' });
   await next.finish(); await next.ended;
   expect(next.publications.at(-1)?.kind).toBe('ended');
   expect(next.launches).toHaveLength(1);
  } finally { await next.close(); await switched.close(); }
 });

 it('retries a quiet resume failure once with full history and keeps only the replacement ref', async () => {
  const f = await cliFixture({ adapter: 'structural' });
  try {
   Object.assign(f.context, { cliSession: await priorSession(), messages: history, locale: 'es' });
   await f.runtime.startRun({ ...f.request, screen }); await f.entered;
   expect(f.prompts[0]).toContain('Reply in español');
   expect(f.prompts[0]).toContain('Studio screen context');
   expect(f.prompts[0]).not.toContain(history[0].text);
   await f.finish({ code: 1 });
   await vi.waitFor(() => expect(f.prompts).toHaveLength(2));
   expect(f.prompts[1]).toContain(history[0].text);
   expect(f.prepared()).toBe(2);
   const runId = f.request.runId + ':fresh';
   await f.lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'text_delta', delta: 'Fresh reply' } } });
   await f.finish({ runId, sessionRef: 'replacement-thread' }); await f.ended;
   // The redactor holds a final "y" (a possible ya29. token) until the reply ends.
   expect(f.publications.map(event => event.kind)).toEqual(['started', 'agent_plugins', 'delta', 'delta', 'ended']);
   expect(f.publications.flatMap(event => event.kind === 'delta' ? [event.payload] : []))
    .toEqual([{ text: 'Fresh repl' }, { text: 'y' }]);
   expect(f.publications.at(-1)?.payload).toMatchObject({ cliSession: { sessionRef: 'replacement-thread' }, cliRun: { retries: 1 } });
  } finally { await f.close(); }
 });

 it('keeps the first native error when a quiet resume and its fresh retry both fail', async () => {
  const f = await cliFixture({ adapter: 'structural' });
  try {
   Object.assign(f.context, { cliSession: await priorSession() });
   await f.runtime.startRun(f.request); await f.entered;
   await f.emitNative({ event: 'error', data: { message: 'Saved thread unavailable' } });
   await f.finish({ code: 1 });
   await vi.waitFor(() => expect(f.prompts).toHaveLength(2));
   await f.finish({ runId: f.request.runId + ':fresh', code: 2 }); await f.ended;
   expect(f.publications.at(-1)).toMatchObject({ kind: 'error', payload: { code: 'unavailable', category: 'cli_failed',
    detail: 'error (cli_failed): Saved thread unavailable' } });
  } finally { await f.close(); }
 });

 it('shows the fresh retry\'s classified failure instead of the quiet resume error', async () => {
  const f = await cliFixture({ adapter: 'structural' });
  try {
   Object.assign(f.context, { cliSession: await priorSession() });
   await f.runtime.startRun(f.request); await f.entered;
   await f.emitNative({ event: 'error', data: { message: 'Saved thread unavailable' } });
   await f.finish({ code: 1 });
   await vi.waitFor(() => expect(f.prompts).toHaveLength(2));
   const runId = f.request.runId + ':fresh';
   await f.lifecycle.emit({ runId, input: { event: 'error', data: { message: 'Free usage limit reached' } } });
   await f.finish({ runId, code: 1 }); await f.ended;
   expect(f.publications.at(-1)).toMatchObject({ kind: 'error', payload: { category: 'RATE_LIMITED',
    detail: expect.stringContaining('Free usage limit reached') } });
  } finally { await f.close(); }
 });

 it('does not start fresh after the owner cancels a quiet resume', async () => {
  const f = await cliFixture({ adapter: 'structural' });
  try {
   Object.assign(f.context, { cliSession: await priorSession(), messages: history });
   await f.runtime.startRun(f.request); await f.entered;
   expect(await f.runtime.cancelRun({ protocolVersion: 1, runId: f.request.runId, reason: 'owner' })).toMatchObject({ ok: true });
   await f.finish({ code: 1 }).catch(() => { /* The interruption is checked by the assertions below. */ });
   await vi.waitFor(async () => expect(await f.runtime.events({ runId: f.request.runId, after: 0, limit: 100 }))
    .toMatchObject({ ok: true, value: expect.arrayContaining([expect.objectContaining({ kind: 'cancelled' })]) }));
   expect(f.prepared()).toBe(1);
   expect(f.prompts).toHaveLength(1);
  } finally { await f.close(); }
 });

 it('does not start fresh after a native tool event', async () => {
  const f = await cliFixture({ adapter: 'structural' });
  try {
   Object.assign(f.context, { cliSession: await priorSession() });
   await f.runtime.startRun(f.request); await f.entered;
   await f.nativeReceipt();
   await f.finish({ code: 1 }); await f.ended;
   expect(f.publications.at(-1)?.kind).toBe('error');
   expect(f.factories()).toBe(1);
  } finally { await f.close(); }
 });

 it('resumes a session record saved by an older version and does not carry its cost on', async () => {
  const f = await cliFixture({ adapter: 'structural', runtimeId: 'claude' });
  try {
   const saved = await priorSession({ runtimeId: 'claude' });
   Object.assign(f.context, { cliSession: { ...saved, cumulativeCostUsdMicros: '125000' } });
   await f.runtime.startRun(f.request); await f.entered;
   await f.emitText({ text: 'Next reply' });
   await f.emitNative({ event: 'agent', data: { type: 'usage', usage: { input_tokens: 3, output_tokens: 2 }, cumulativeCostUsd: 0.2, costSessionId: sessionRef } });
   await f.finish({ sessionRef }); await f.ended;
   expect(f.publications.at(-1)?.payload).toEqual({ usage: { inputTokens: 3, outputTokens: 2 }, cliSession: expect.objectContaining({ sessionRef }),
    cliRun: { stages: expect.any(Array), nativeEvent: { kind: 'end', eventId: 'run:4', status: 'succeeded', code: 0 } } });
   expect(f.publications.at(-1)?.payload).not.toHaveProperty('cliSession.cumulativeCostUsdMicros');
  } finally { await f.close(); }
 });

 it('uses an explicit concrete Claude model and the same cwd with or without attachments', async () => {
  const first = await cliFixture({ adapter: 'jini', runtimeId: 'claude' });
  const next = await cliFixture({ adapter: 'jini', runtimeId: 'claude', cwd: first.root });
  try {
   first.detection.models = [{ id: 'opus[1m]', label: 'Default', identityKind: 'alias' }, ...first.detection.models];
   await first.runtime.startRun(first.request); await first.entered;
   const argv = first.launches[0].argv;
   expect(argv[argv.indexOf('--model') + 1]).toBe(first.context.settings.model);
   const inventory = await first.cli.inventory({});
   expect(inventory.ok && inventory.value.runtimes[0].models[0].id).toBe(first.context.settings.model);
   first.child.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: sessionRef }) + '\n');
   await first.emitText({ text: 'First reply' }); await first.finish(); await first.ended;
   Object.assign(next.context, { cliSession: receipt({ fixture: first }),
    documents: [{ name: 'attachment.csv', bytes: new TextEncoder().encode('item,count') }] });
   await next.runtime.startRun(next.request); await next.entered;
   expect(next.launches[0].cwd).toBe(first.launches[0].cwd);
   expect(next.launches[0].argv).toContain('--resume');
   expect(next.launches[0].argv).toContain(sessionRef);
   await vi.waitFor(() => expect(next.prompts.join('')).toContain('attachment.csv'));
   await next.emitText({ text: 'Next reply' }); await next.finish(); await next.ended;
  } finally { await next.close(); await first.close(); }
 });

 it.each(['effort', 'tool scope'] as const)('starts fresh on a different %s before attempting resume', async changed => {
  const f = await cliFixture({ adapter: 'structural' });
  try {
   Object.assign(f.context, { cliSession: await priorSession(), messages: history });
   if (changed === 'effort') {
    Object.assign(f.context.settings, { effort: 'high' });
    f.detection.reasoningOptions = [{ id: 'high', label: 'High' }];
   } else f.client.loadTools = async () => ({ ok: true, value: [] });
   await f.runtime.startRun(f.request); await f.entered;
   expect(f.prompts[0]).toContain(history[0].text);
   expect(f.factories()).toBe(1);
  } finally { await f.close(); }
 });
});
