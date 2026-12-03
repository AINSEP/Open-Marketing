import { addonCall, installFixture } from './support/addon-calls.js';
import type { AddonSummary, ApprovalResponse, IntegrationSummary, Outcome } from '@open-marketing/contracts';
import { expect, it } from 'vitest';
import { createSampleStudioApi } from '../src/shared/api/index.js';
import { sampleCards, sampleCredentialCards, sampleIntegrationPlugins } from '../src/shared/api/sample-data.js';
import { testRuntime } from './support/runtime.js';

const recorded = { ok: true, value: { status: 'recorded' } } as const;
const unavailable = { ok: false, error: { code: 'unavailable', message: 'Sample run unavailable', retryable: false } } as const;
const invalidAddon = { ok: false, error: { code: 'invalid_input', message: 'Invalid sample add-on request', retryable: false } } as const;

function value<T>(required: { result: Outcome<T> }): T {
  if (!required.result.ok) throw new Error(required.result.error.message);
  return required.result.value;
}

function fixture() {
  const time = testRuntime();
  const api = createSampleStudioApi({ runtime: time.runtime });
  const signal = new AbortController().signal;
  const start = ({ text = 'Open campaigns', id = 'prompt' } = {}) => api.start({ message: { id, role: 'user', text }, signal });
  const card = sampleCards({ clock: time.runtime.clock })[1];
  const response: ApprovalResponse = { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' };
  return { api, addons: api.addons!, time, signal, start, response };
}

function input(required: { runId: string; after?: number; signal: AbortSignal }) {
  return { runId: required.runId, after: required.after ?? 0, signal: required.signal };
}

async function nextFrame(required: { iterator: AsyncIterator<unknown>; time: ReturnType<typeof testRuntime> }) {
  const next = required.iterator.next();
  required.time.advance({ ms: 450 });
  return next;
}

it('A01 starts distinct sample runs with expiry derived from the injected clock', async () => {
  const f = fixture();
  expect(await f.start()).toEqual({ ok: true, value: { runId: 'test-1', status: 'pending', expiresAt: 61000 } });
  f.time.advance({ ms: 17 });
  expect(await f.start({ id: 'second' })).toEqual({ ok: true, value: { runId: 'test-2', status: 'pending', expiresAt: 61017 } });
});

it('A02 refuses pre-aborted and non-user starts before admitting a fresh valid message', async () => {
  const f = fixture();
  const aborted = AbortSignal.abort();
  expect(await f.api.start({ message: { id: 'abort', role: 'user', text: 'Open campaigns' }, signal: aborted })).toEqual(unavailable);
  expect(await f.api.start({ message: { id: 'assistant', role: 'assistant', text: 'Assistant message' }, signal: f.signal })).toEqual(unavailable);
  expect(value({ result: await f.start() }).runId).toBe('test-1');
});

it('A03 bounds retained runs while fresh adapters have independent capacity', async () => {
  const f = fixture();
  for (let i = 1; i <= 100; i++) expect(value({ result: await f.start({ id: 'message-' + i }) }).runId).toBe('test-' + i);
  expect(await f.start({ id: 'over-bound' })).toEqual(unavailable);
  expect(value({ result: await fixture().start() }).runId).toBe('test-1');
});

it('A04 resumes at the next event after a cursor and preserves the navigation and terminal frames', async () => {
  const f = fixture();
  const { runId } = value({ result: await f.start({ text: '  Open   campaigns  ' }) });
  const iterator = f.api.events(input({ runId, after: 2, signal: f.signal }))[Symbol.asyncIterator]();
  expect(await nextFrame({ iterator, time: f.time })).toEqual({ done: false, value: { ok: true, value: {
    protocolVersion: 1, runId, eventId: runId + '-3', sequence: 3, kind: 'delta', correlationId: runId + '-correlation', traceId: runId + '-trace',
    payload: { type: 'navigation', action: { kind: 'navigate', actionId: runId + '-nav', target: 'campaigns' } },
  } } });
  expect(await nextFrame({ iterator, time: f.time })).toEqual({ done: false, value: { ok: true, value: {
    protocolVersion: 1, runId, eventId: runId + '-4', sequence: 4, kind: 'ended', correlationId: runId + '-correlation', traceId: runId + '-trace',
    payload: { type: 'status', text: 'Sample reply complete' },
  } } });
  expect(await iterator.next()).toEqual({ done: true, value: undefined });
});

it('A05 ends a free-form sample response without synthesizing navigation', async () => {
  const f = fixture();
  const { runId } = value({ result: await f.start({ text: 'Write campaign ideas' }) });
  const iterator = f.api.events(input({ runId, after: 2, signal: f.signal }))[Symbol.asyncIterator]();
  const last = await nextFrame({ iterator, time: f.time });
  expect(last).toEqual({ done: false, value: { ok: true, value: {
    protocolVersion: 1, runId, eventId: runId + '-3', sequence: 3, kind: 'ended', correlationId: runId + '-correlation', traceId: runId + '-trace',
    payload: { type: 'status', text: 'Sample reply complete' },
  } } });
  expect(await iterator.next()).toEqual({ done: true, value: undefined });
});

it('A06 refuses an unknown stream and yields data on a valid run retry', async () => {
  const f = fixture();
  const unknown = f.api.events(input({ runId: 'not-started', signal: f.signal }))[Symbol.asyncIterator]();
  expect(await unknown.next()).toEqual({ done: false, value: unavailable });
  expect(await unknown.next()).toEqual({ done: true, value: undefined });
  const { runId } = value({ result: await f.start() });
  const iterator = f.api.events(input({ runId, signal: f.signal }))[Symbol.asyncIterator]();
  const frame = await nextFrame({ iterator, time: f.time });
  expect(frame).toEqual({ done: false, value: { ok: true, value: {
    protocolVersion: 1, runId, eventId: runId + '-1', sequence: 1, kind: 'delta', correlationId: runId + '-correlation', traceId: runId + '-trace',
    payload: { type: 'status', text: 'Sample response · no external tools' },
  } } });
  await iterator.return?.();
});

it('A07 suppresses an in-flight frame after cancellation without cancelling another run', async () => {
  const f = fixture();
  const { runId } = value({ result: await f.start() });
  const iterator = f.api.events(input({ runId, signal: f.signal }))[Symbol.asyncIterator]();
  const next = iterator.next();
  expect(await f.api.cancel({ runId, reason: 'owner' })).toEqual({ ok: true, value: { runId, status: 'cancelled' } });
  f.time.advance({ ms: 450 });
  expect(await next).toEqual({ done: true, value: undefined });
  const second = value({ result: await f.start({ id: 'next' }) });
  const stream = f.api.events(input({ runId: second.runId, after: 3, signal: f.signal }))[Symbol.asyncIterator]();
  const last = await nextFrame({ iterator: stream, time: f.time });
  expect(last).toEqual({ done: false, value: { ok: true, value: {
    protocolVersion: 1, runId: second.runId, eventId: second.runId + '-4', sequence: 4, kind: 'ended',
    correlationId: second.runId + '-correlation', traceId: second.runId + '-trace', payload: { type: 'status', text: 'Sample reply complete' },
  } } });
  await stream.return?.();
});

it('A08 ends a frame already in flight when its signal is aborted', async () => {
  const f = fixture();
  const { runId } = value({ result: await f.start() });
  const abort = new AbortController();
  const iterator = f.api.events(input({ runId, signal: abort.signal }))[Symbol.asyncIterator]();
  const next = iterator.next();
  abort.abort();
  expect(await next).toEqual({ done: true, value: undefined });
});

it('A09 refuses a card at exact expiry and accepts the same fixture before expiry', async () => {
  const expired = fixture();
  expired.time.advance({ ms: 900000 });
  expect(await expired.api.approve({ response: expired.response })).toEqual({
    ok: false, error: { code: 'forbidden', message: 'Sample card no longer permits this response', retryable: false },
  });
  const fresh = fixture();
  fresh.time.advance({ ms: 899999 });
  expect(await fresh.api.approve({ response: fresh.response })).toEqual(recorded);
});

it('A10 keeps an accepted approval replayable and rejects a competing choice', async () => {
  const f = fixture();
  expect(await f.api.approve({ response: f.response })).toEqual(recorded);
  expect(await f.api.approve({ response: { ...f.response, choice: 'cancel' } })).toEqual({
    ok: false, error: { code: 'conflict', message: 'Sample card already has a different choice', retryable: false },
  });
  expect(await f.api.approve({ response: f.response })).toEqual(recorded);
});

it('A11 retains newest telemetry in order without sharing it across preview adapters', async () => {
  const f = fixture();
  const events = Array.from({ length: 104 }, (_, at) => ({ kind: 'product', name: 'screen.viewed', screen: 'creative', at } as const));
  for (const event of events) expect(await f.api.captureEvent!({ event })).toEqual(recorded);
  expect(await f.api.recentEvents!({})).toEqual({ ok: true, value: { items: events.slice(4) } });
  expect(await fixture().api.recentEvents!({})).toEqual({ ok: true, value: { items: [] } });
});

function connection(required: { index: number }): IntegrationSummary {
  return { connectionId: 'connection-' + required.index, pluginId: 'sample-key-service', status: 'saved' };
}

it('A12 round-trips generated page lengths and cursors over saved integrations', async () => {
  const { addons } = fixture();
  const items = Array.from({ length: 17 }, (_, index) => connection({ index }));
  for (const { connectionId, pluginId } of items) {
    expect(await addons.connect({ request: { connectionId, pluginId, plaintext: 'memory-only-fixture' } }))
      .toEqual({ ok: true, value: { connectionId, pluginId, status: 'saved' } });
  }
  let seed = 726;
  for (let offset = 0; offset < items.length;) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const limit = Math.min(seed % 5 + 1, items.length - offset);
    const end = offset + limit;
    const result = await addons.integrations({ query: { limit, ...(offset === 0 ? {} : { cursor: String(offset) }) } });
    expect(result).toEqual({ ok: true, value: { items: items.slice(offset, end), cursor: end < items.length ? String(end) : null } });
    offset = end;
  }
});

it('A13 rejects a malformed offset before serving a corrected add-on page', async () => {
  const { addons } = fixture();
  for (const cursor of ['-1', 'bad-offset', '1.5', '9007199254740992']) {
    expect(await addons.list({ query: { limit: 1, cursor } })).toEqual(unavailable);
  }
  expect(await addons.list({ query: { limit: 1, cursor: '1' } }))
    .toEqual({ ok: true, value: { items: [sampleIntegrationPlugins[1]], cursor: null } });
});

it('A14 keeps mutations to returned page rows out of stored add-on data', async () => {
  const { addons } = fixture();
  const query = { limit: 1, kind: 'agent-plugin' } as const;
  const first = value({ result: await addons.list({ query }) });
  Object.assign(first.items[0], { name: 'Changed by consumer' });
  expect(await addons.list({ query })).toEqual({ ok: true, value: { items: [sampleIntegrationPlugins[0]], cursor: '1' } });
});

function fileUpload(required: { path: string }) {
  return { upload: { kind: 'files' as const, files: [{ path: required.path, base64: 'YQ==' }] } };
}

it('A15 classifies nested upload manifests and installs each fixture disabled', async () => {
  const { addons, api } = fixture();
  const manifests = [
    ['charts/jini.plugin.json', 'plugin'], ['agent/plugin.json', 'agent-plugin'], ['skills/writer/SKILL.md', 'skill'],
  ] as const;
  const rows: AddonSummary[] = [];
  for (const [index, [path, kind]] of manifests.entries()) {
    const id = 'test-' + (index + 1);
    const row = { id, kind, name: 'Uploaded sample ' + kind, description: 'Preview fixture; no code executed', version: '1', revision: id, enabled: false } as const;
    expect(await installFixture({ api: api, input: fileUpload({ path }) })).toEqual({ ok: true, value: row });
    rows.push(row);
  }
  expect(await addons.list({ query: { limit: 5 } })).toEqual({ ok: true, value: { items: [...sampleIntegrationPlugins, ...rows], cursor: null } });
});

it('A16 rejects an unidentified folder and accepts a valid manifest on retry', async () => {
  const { addons, api } = fixture();
  expect(await installFixture({ api: api, input: fileUpload({ path: 'unrecognized.txt' }) })).toEqual(invalidAddon);
  expect(await installFixture({ api: api, input: fileUpload({ path: 'SKILL.md' }) })).toEqual({ ok: true, value: {
    id: 'test-1', kind: 'skill', name: 'Uploaded sample skill', description: 'Preview fixture; no code executed', version: '1', revision: 'test-1', enabled: false,
  } });
});

it('A17 applies enable and remove to the matched add-on in subsequent listings', async () => {
  const { addons, api } = fixture();
  const row = value({ result: await installFixture({ api: api, input: fileUpload({ path: 'SKILL.md' }) }) });
  const scope = { id: row.id, kind: row.kind };
  expect(await addonCall({ api: api, name: 'addons_set_enabled', input: { ...scope, kind: 'plugin', enabled: true } })).toEqual(unavailable);
  const enabled = { ...row, enabled: true };
  expect(await addonCall({ api: api, name: 'addons_set_enabled', input: { ...scope, enabled: true } })).toEqual({ ok: true, value: enabled });
  expect(await addons.list({ query: { limit: 10, kind: row.kind } })).toEqual({ ok: true, value: { items: [enabled], cursor: null } });
  expect(await addonCall({ api: api, name: 'addons_uninstall', input: scope })).toEqual({ ok: true, value: { ...scope, removed: true } });
  expect(await addons.list({ query: { limit: 10, kind: row.kind } })).toEqual({ ok: true, value: { items: [], cursor: null } });
  expect(await addonCall({ api: api, name: 'addons_uninstall', input: scope })).toEqual(unavailable);
});

it('A19 records a corrected navigation acknowledgement after boundary rejection', async () => {
  const { api } = fixture();
  const result = { status: 'completed', actionId: 'sample-nav', target: 'campaigns' } as const;
  const malformed = { ...result, unexpected: true };
  const refused = await api.acknowledgeNavigation({ result: malformed });
  expect(refused).toEqual({ ok: false, error: { code: 'invalid_input', message: 'Boundary validation failed', retryable: false } });
  expect(await api.acknowledgeNavigation({ result })).toEqual(recorded);
  expect(await api.acknowledgeNavigation({ result })).toEqual(recorded);
});

it('A20 returns explicit unavailability for non-preview session capabilities', async () => {
  const f = fixture();
  const read = [f.api.settings!({}), f.api.conversations!({}), f.api.conversation!({ conversationId: 'fixture-chat' }),
    f.api.setSettings!({ settings: { mode: 'sandbox', model: 'sandbox', connectionId: null } })];
  for (const result of read) expect(await result).toEqual(unavailable);
  expect(value({ result: await f.api.snapshot({}) }).mode).toBe('sample');
});

it('A21 refuses a duplicate integration ID without replacing the existing record', async () => {
  const { addons } = fixture();
  const saved = connection({ index: 0 });
  const request = { connectionId: saved.connectionId, pluginId: saved.pluginId, plaintext: 'fixture' };
  expect(await addons.connect({ request })).toEqual({ ok: true, value: saved });
  expect(await addons.connect({ request: { ...request, pluginId: 'sample-oauth-service' } })).toEqual({
    ok: false, error: { code: 'conflict', message: 'Use a new connection ID', retryable: false },
  });
  expect(await addons.integrations({ query: { limit: 2 } })).toEqual({ ok: true, value: { items: [saved], cursor: null } });
});

it('A22 exposes only public OAuth client status and clears it on removal', async () => {
  const { addons, api } = fixture();
  const pluginId = 'sample-oauth-service';
  const configured = { configured: true, clientId: 'preview-app' };
  const status = { credentialCards: sampleCredentialCards.filter(card => card.pluginId === pluginId), connections: [], connectionsCursor: null };
  expect(await addons.setOAuthClient({ request: { pluginId, client: { clientId: 'preview-app', clientSecret: 'private-fixture' } } }))
    .toEqual({ ok: true, value: configured });
  expect(await addons.oauthStatus({ query: { pluginId } })).toEqual({ ok: true, value: { ...status, ...configured } });
  expect(await addonCall({ api, name: 'integrations_oauth_client_clear', input: { pluginId } })).toEqual({ ok: true, value: { configured: false } });
  expect(await addons.oauthStatus({ query: { pluginId } })).toEqual({ ok: true, value: { ...status, configured: false } });
});

it('A23 reflects plugin secret configuration and clearing without returning the submitted value', async () => {
  const { addons, api } = fixture();
  const pluginId = 'sample-key-service';
  await addons.setPluginSecret({ request: { pluginId, values: { token: 'private-fixture' } } });
  expect(await addons.pluginSecretStatus({ pluginId })).toEqual({ ok: true, value: { configured: true } });
  await addonCall({ api, name: 'integrations_plugin_secret_clear', input: { pluginId } });
  expect(await addons.pluginSecretStatus({ pluginId })).toEqual({ ok: true, value: { configured: false } });
});

it('A24 preserves the alert sender when only the mail provider selection changes', async () => {
  const { addons, api } = fixture();
  const request = { selected: 'sample-mail-service', alertFrom: 'alerts@example.test' };
  expect(await addonCall({ api: api, name: 'om_mail_provider_set', input: request })).toEqual({ ok: true, value: request });
  expect(await addonCall({ api: api, name: 'om_mail_provider_set', input: { selected: null } })).toEqual({ ok: true, value: { selected: null } });
  const { selected, alertFrom } = value({ result: await addons.mailProviderSettings({}) });
  expect({ selected, alertFrom }).toEqual({ selected: null, alertFrom: request.alertFrom });
});

it('A25 refuses a mail provider outside the candidate set without persisting it', async () => {
  const { addons, api } = fixture();
  const request = { selected: 'sample-mail-relay' };
  expect(await addonCall({ api: api, name: 'om_mail_provider_set', input: request })).toEqual({ ok: true, value: request });
  expect(await addonCall({ api: api, name: 'om_mail_provider_set', input: { selected: 'not-a-mail-provider' } })).toEqual(invalidAddon);
  expect(value({ result: await addons.mailProviderSettings({}) }).selected).toBe(request.selected);
});

it('A26 persists a disconnected public integration status in later pages', async () => {
  const { addons, api } = fixture();
  const { connectionId, pluginId } = connection({ index: 8 });
  const request = { connectionId };
  expect(await addonCall({ api: api, name: 'integrations_disconnect', input: request })).toEqual(unavailable);
  await addons.connect({ request: { connectionId, pluginId, plaintext: 'preview-only-fixture' } });
  const row = { connectionId, pluginId, status: 'disconnected' };
  expect(await addonCall({ api: api, name: 'integrations_disconnect', input: request })).toEqual({ ok: true, value: row });
  expect(await addons.integrations({ query: { limit: 1 } })).toEqual({ ok: true, value: { items: [row], cursor: null } });
});

it('A27 requires an explicit kind for a ZIP upload and installs the repaired request disabled', async () => {
  const { addons, api } = fixture();
  const upload = { kind: 'zip', base64: 'YQ==' } as const;
  expect(await installFixture({ api: api, input: { upload } })).toEqual(invalidAddon);
  expect(await installFixture({ api: api, input: { upload, kind: 'agent-plugin' } })).toEqual({ ok: true, value: {
    id: 'test-1', kind: 'agent-plugin', name: 'Uploaded sample agent-plugin', description: 'Preview fixture; no code executed',
    version: '1', revision: 'test-1', enabled: false,
  } });
});

it('A28 refuses an unmatched approval digest and allows the exact card response afterward', async () => {
  const f = fixture();
  expect(await f.api.approve({ response: { ...f.response, argumentsDigest: '0'.repeat(64) } })).toEqual({
    ok: false, error: { code: 'forbidden', message: 'Sample card no longer permits this response', retryable: false },
  });
  expect(await f.api.approve({ response: f.response })).toEqual(recorded);
});

it('A29 rejects malformed message input and starts when the boundary is repaired', async () => {
  const f = fixture();
  expect(await f.api.start({ message: { role: 'user', id: '', text: 'Fixture' }, signal: f.signal })).toEqual({
    ok: false, error: { code: 'invalid_input', message: 'Boundary validation failed', retryable: false },
  });
  expect(value({ result: await f.start() }).runId).toBe('test-1');
});

it('A30 rejects server-only trace events without storing them in preview telemetry', async () => {
  const { api } = fixture();
  expect(await api.captureEvent!({ event: { kind: 'trace', name: 'approval.submit', outcome: 'recorded', at: 1120,
    correlationId: 'sample-correlation', traceId: 'sample-trace' } as never })).toEqual(unavailable);
  expect(await api.recentEvents!({})).toEqual({ ok: true, value: { items: [] } });
});

it('A31 refuses to cancel a missing run and cancels a known run on retry', async () => {
  const f = fixture();
  expect(await f.api.cancel({ runId: 'missing', reason: 'owner' })).toEqual(unavailable);
  const { runId } = value({ result: await f.start() });
  expect(await f.api.cancel({ runId, reason: 'owner' })).toEqual({ ok: true, value: { runId, status: 'cancelled' } });
});

const invalidBoundary = { ok: false, error: { code: 'invalid_input', message: 'Boundary validation failed', retryable: false } } as const;

it('A32 rejects a malformed cancellation before cancelling the same run with a valid reason', async () => {
  const f = fixture();
  const { runId } = value({ result: await f.start() });
  expect(await f.api.cancel({ runId, reason: 'ui-close' as never })).toEqual(invalidBoundary);
  expect(await f.api.cancel({ runId, reason: 'owner' })).toEqual({ ok: true, value: { runId, status: 'cancelled' } });
});

it('A33 rejects a malformed approval before recording a repaired response', async () => {
  const f = fixture();
  expect(await f.api.approve({ response: { ...f.response, argumentsDigest: 'short' } })).toEqual(invalidBoundary);
  expect(await f.api.approve({ response: f.response })).toEqual(recorded);
});

it('A34 rejects an OAuth update without a client ID and accepts valid input on retry', async () => {
  const { addons, api } = fixture();
  const pluginId = 'sample-oauth-service';
  expect(await addons.setOAuthClient({ request: { pluginId, client: { clientId: '' } } })).toEqual(invalidAddon);
  expect(await addons.setOAuthClient({ request: { pluginId, client: { clientId: 'preview-retry' } } }))
    .toEqual({ ok: true, value: { configured: true, clientId: 'preview-retry' } });
});

it('A35 rejects malformed OAuth status queries and accepts a plugin status lookup on retry', async () => {
  const { addons } = fixture();
  expect(await addons.oauthStatus({ query: { transactionId: '' } })).toEqual(invalidAddon);
  expect(await addons.oauthStatus({ query: { pluginId: 'no-credential-fixture' } })).toEqual({ ok: true, value: { configured: false } });
});

it('A36 reports an expired sign-in transaction in preview without inventing a connection', async () => {
  const { addons, api } = fixture();
  expect(await addons.oauthStatus({ query: { transactionId: 'fixture-transaction' } })).toEqual({ ok: true, value: { status: 'expired' } });
});

it('A37 refuses a malformed plugin secret and keeps the saved configuration', async () => {
  const { addons, api } = fixture();
  const pluginId = 'sample-key-service';
  await addons.setPluginSecret({ request: { pluginId, values: { token: 'fixture-value' } } });
  expect(await addons.setPluginSecret({ request: { pluginId, values: { token: '' } } })).toEqual(invalidAddon);
  expect(await addons.pluginSecretStatus({ pluginId })).toEqual({ ok: true, value: { configured: true } });
});

it('A38 gives a validation error for an empty secret status ID and reads the repaired ID', async () => {
  const { addons } = fixture();
  expect(await addons.pluginSecretStatus({ pluginId: '' })).toEqual(invalidAddon);
  expect(await addons.pluginSecretStatus({ pluginId: 'sample-key-service' })).toEqual({ ok: true, value: { configured: false } });
});

it('A39 rejects a zero-sized add-on page and serves the first row on corrected input', async () => {
  const { addons } = fixture();
  expect(await addons.list({ query: { limit: 0 } })).toEqual(invalidAddon);
  expect(await addons.list({ query: { limit: 1 } })).toEqual({ ok: true, value: { items: [sampleIntegrationPlugins[0]], cursor: '1' } });
});

it('A40 rejects malformed upload bytes without reserving a sample install ID', async () => {
  const { addons, api } = fixture();
  const request = { upload: { kind: 'files' as const, files: [{ path: 'SKILL.md', base64: '!' }] } };
  expect(await installFixture({ api: api, input: request })).toEqual(invalidAddon);
  const installed = value({ result: await installFixture({ api: api, input: fileUpload({ path: 'SKILL.md' }) }) });
  expect(installed.id).toBe('test-1');
});

it('A41 refuses an install beyond capacity and keeps the last admitted row', async () => {
  const { addons, api } = fixture();
  const request = fileUpload({ path: 'SKILL.md' });
  const installed = [];
  for (let index = sampleIntegrationPlugins.length; index < 100; index++) {
    installed.push(value({ result: await installFixture({ api: api, input: request }) }));
  }
  const last = installed.at(-1);
  expect(last?.id).toBe('test-98');
  expect(await installFixture({ api: api, input: request })).toEqual(invalidAddon);
  expect(await addons.list({ query: { cursor: '99', limit: 1 } })).toEqual({ ok: true, value: { items: [last], cursor: null } });
});

it('A42 rejects an invalid enable scope and updates the correctly scoped row', async () => {
  const { addons, api } = fixture();
  const first = sampleIntegrationPlugins[0];
  const request = { id: first.id, kind: first.kind, enabled: true };
  expect(await addonCall({ api: api, name: 'addons_set_enabled', input: { ...request, id: '' } })).toEqual(invalidAddon);
  expect(await addonCall({ api: api, name: 'addons_set_enabled', input: request })).toEqual({ ok: true, value: { ...first, enabled: true } });
});

it('A43 rejects an invalid uninstall scope and removes the correctly scoped row', async () => {
  const { addons, api } = fixture();
  const first = sampleIntegrationPlugins[0];
  const request = { id: first.id, kind: first.kind };
  expect(await addonCall({ api: api, name: 'addons_uninstall', input: { ...request, id: '' } })).toEqual(invalidAddon);
  expect(await addonCall({ api: api, name: 'addons_uninstall', input: request })).toEqual({ ok: true, value: { ...request, removed: true } });
  expect(await addons.list({ query: { limit: 2 } })).toEqual({ ok: true, value: { items: [sampleIntegrationPlugins[1]], cursor: null } });
});

it('A44 rejects oversize integration pages and accepts a bounded retry', async () => {
  const { addons } = fixture();
  expect(await addons.integrations({ query: { limit: 101 } })).toEqual(invalidAddon);
  expect(await addons.integrations({ query: { limit: 100 } })).toEqual({ ok: true, value: { items: [], cursor: null } });
});

it('A45 rejects empty integration plaintext before accepting a corrected connection', async () => {
  const { addons } = fixture();
  const row = connection({ index: 4 });
  const { connectionId, pluginId } = row;
  expect(await addons.connect({ request: { connectionId, pluginId, plaintext: '' } })).toEqual(invalidAddon);
  expect(await addons.connect({ request: { connectionId, pluginId, plaintext: 'fixture-value' } })).toEqual({ ok: true, value: row });
});

it('A46 refuses a connection over the bound and preserves the saved records', async () => {
  const { addons } = fixture();
  for (let index = 0; index < 100; index++) {
    const row = connection({ index });
    const { connectionId, pluginId } = row;
    expect(await addons.connect({ request: { connectionId, pluginId, plaintext: 'fixture-value' } })).toEqual({ ok: true, value: row });
  }
  expect(await addons.connect({ request: { connectionId: 'over-bound', pluginId: 'sample-key-service', plaintext: 'fixture-value' } }))
    .toEqual(invalidAddon);
  expect(await addons.integrations({ query: { cursor: '99', limit: 2 } }))
    .toEqual({ ok: true, value: { items: [connection({ index: 99 })], cursor: null } });
});

it('A47 rejects a malformed disconnect and accepts the corrected ID', async () => {
  const { addons, api } = fixture();
  const { connectionId, pluginId } = connection({ index: 3 });
  await addons.connect({ request: { connectionId, pluginId, plaintext: 'fixture-value' } });
  expect(await addonCall({ api: api, name: 'integrations_disconnect', input: { connectionId: '' } })).toEqual(invalidAddon);
  expect(await addonCall({ api: api, name: 'integrations_disconnect', input: { connectionId } })).toEqual({ ok: true, value: { connectionId, pluginId, status: 'disconnected' } });
});
