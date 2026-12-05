import { describe, expect, it, vi } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cliSessionSchema } from '@open-marketing/contracts';
import { cliFixture } from './support/cli.js';

const sessionRef = '019eef4f-7409-7c82-bebe-30504eed3959';
const history = [{ id: 'old', role: 'assistant', text: 'History already held by the native session.' }];
const screen = { page: 'media-library', tab: 'library' } as const;
type Fixture = Awaited<ReturnType<typeof cliFixture>>;

function receipt(required: { fixture: Fixture }) {
 return cliSessionSchema.parse((required.fixture.publications.at(-1)?.payload as { cliSession?: unknown }).cliSession);
}

async function priorSession(required: { runtimeId?: string; cumulativeCostUsd?: number } = {}) {
 const f = await cliFixture({ adapter: 'structural', runtimeId: required.runtimeId });
 try {
  await f.runtime.startRun(f.request); await f.entered;
  await f.emitText({ text: 'First reply' });
  if (required.cumulativeCostUsd !== undefined) await f.emitNative({ event: 'agent',
   data: { type: 'usage', cumulativeCostUsd: required.cumulativeCostUsd, costSessionId: sessionRef } });
  await f.finish({ sessionRef }); await f.ended;
  return receipt({ fixture: f });
 } finally { await f.close(); }
}

describe('native resume', () => {
 it('captures Codex thread.started and resumes without the unchanged context or history', async () => {
  const first = await cliFixture({ adapter: 'jini' });
  const next = await cliFixture({ adapter: 'jini', cwd: first.root, home: first.home });
  try {
   await first.runtime.startRun({ ...first.request, screen });
   await first.entered;
   const firstHome = first.launches[0].env.CODEX_HOME!;
   const rollout = 'rollout-' + sessionRef + '.jsonl';
   await writeFile(join(firstHome, 'sessions', rollout), 'offline rollout');
   first.child.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: sessionRef }) + '\n');
   await first.emitText({ text: 'First reply' });
   await first.finish(); await first.ended;
   const prior = receipt({ fixture: first });
   expect(prior.sessionRef).toBe(sessionRef);
   Object.assign(next.context, { cliSession: prior, messages: history });
   await next.runtime.startRun({ ...next.request, screen });
   await next.entered;
   expect(next.launches[0].argv.slice(0, 2)).toEqual(['exec', 'resume']);
   expect(next.launches[0].argv).toContain(sessionRef);
   const nextHome = next.launches[0].env.CODEX_HOME!;
   expect(nextHome).not.toBe(firstHome);
   expect(await readFile(join(nextHome, 'sessions', rollout), 'utf8')).toBe('offline rollout');
   await vi.waitFor(() => expect(next.prompts.join('')).toContain('user: ' + next.request.prompt));
   expect(next.prompts.join('')).not.toMatch(/History already held|Use OM tools|Studio screen context/);
   expect(await next.cli.inventory({})).toMatchObject({ ok: true, value: { launches: [{ argv: expect.arrayContaining(['[native session]']) }] } });
   await next.emitText({ text: 'Next reply' });
   await next.finish(); await next.ended;
   expect(next.publications.at(-1)?.kind).toBe('ended');
  } finally { await next.close(); await first.close(); }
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
   expect(f.publications.map(event => event.kind)).toEqual(['started', 'agent_plugins', 'delta', 'ended']);
   expect(f.publications.at(-1)?.payload).toMatchObject({ cliSession: { sessionRef: 'replacement-thread' } });
  } finally { await f.close(); }
 });

 it('does not start fresh after the owner cancels a quiet resume', async () => {
  const f = await cliFixture({ adapter: 'structural' });
  try {
   Object.assign(f.context, { cliSession: await priorSession(), messages: history });
   await f.runtime.startRun(f.request); await f.entered;
   expect(await f.runtime.cancelRun({ protocolVersion: 1, runId: f.request.runId, reason: 'owner' })).toMatchObject({ ok: true });
   await f.finish({ code: 1 }).catch(() => {});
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

 it('reports the change in cumulative cost without subtracting turn-local token counts', async () => {
  const f = await cliFixture({ adapter: 'structural', runtimeId: 'claude' });
  try {
   Object.assign(f.context, { cliSession: await priorSession({ runtimeId: 'claude', cumulativeCostUsd: 0.125 }) });
   await f.runtime.startRun(f.request); await f.entered;
   await f.emitText({ text: 'Next reply' });
   await f.emitNative({ event: 'agent', data: { type: 'usage', usage: { input_tokens: 3, output_tokens: 2 }, cumulativeCostUsd: 0.2, costSessionId: sessionRef } });
   await f.finish({ sessionRef }); await f.ended;
   expect(f.publications.at(-1)?.payload).toMatchObject({
    usage: { inputTokens: 3, outputTokens: 2, costUsdMicros: '75000' },
    cliSession: { sessionRef, cumulativeCostUsdMicros: '200000' },
   });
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
