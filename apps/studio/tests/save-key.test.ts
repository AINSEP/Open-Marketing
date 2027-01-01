import type { CredentialCard, IntegrationSummary } from '@open-marketing/contracts';
import { expect, it, vi } from 'vitest';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { saveKey, type KeyCard } from '../src/widgets/om-chat/index.js';
import { testRuntime } from './support/runtime.js';

type Addons = NonNullable<StudioApiPort['addons']>;
const pluginId = 'fixture';
const secret = ({ name }: { name: string }) => ({ name, label: name, hint: '', required: true });
const card = (optional: Partial<CredentialCard> = {}) => ({ pluginId, target: 'fixture', saveKind: 'api-key', title: 'Fixture', intro: '', secretFields: [secret({ name: 'token' })], ...optional }) as CredentialCard;

/** A server that keeps connections by ID, as the real one does. */
function server({ cards, connections = [], refuse }: { cards: CredentialCard[]; connections?: IntegrationSummary[]; refuse?: string }) {
  const requests: Parameters<Addons['connect']>[0]['request'][] = [];
  const refused = { ok: false as const, error: { code: 'invalid_input' as const, message: refuse ?? '', retryable: false } };
  const addons = {
    async connect({ request }: Parameters<Addons['connect']>[0]) {
      requests.push(request);
      if (refuse) return refused;
      const row = { connectionId: request.connectionId, pluginId, status: 'saved' as const };
      const at = connections.findIndex(item => item.connectionId === row.connectionId);
      if (at < 0) connections.push(row); else connections[at] = row;
      return { ok: true as const, value: row };
    },
    oauthStatus: async () => ({ ok: true as const, value: { configured: false, credentialCards: cards, connections: [...connections], connectionsCursor: null } }),
    setPluginSecret: vi.fn(async () => refused),
  } as unknown as Addons;
  return { addons, requests, connections };
}
async function save({ f, values, row, tokenPaste }: { f: ReturnType<typeof server>; values: Record<string, string>; row: KeyCard; tokenPaste?: StudioApiPort['tokenPaste'] }) {
  return saveKey({ api: { addons: f.addons, tokenPaste } as StudioApiPort, addons: f.addons, runtime: testRuntime().runtime, row, values, signal: new AbortController().signal });
}
const stale = (shown: CredentialCard): KeyCard => ({ card: shown, saved: null, connections: [] });

it.each(['token', 'apiKey'])('saves the one secret of a key card whatever the card calls it (%s)', async name => {
  const shown = card({ secretFields: [secret({ name })] as CredentialCard['secretFields'] });
  const f = server({ cards: [shown] });
  expect(await save({ f, row: stale(shown), values: { [name]: 'fixture-key' } })).toEqual({ ok: true });
  expect(f.requests).toEqual([{ pluginId, connectionId: 'fixture', plaintext: 'fixture-key', replace: true }]);
});

it.each(['token', 'apiKey'])('sends a key with a known shape to the paste route under any field name (%s)', async name => {
  const shown = card({ secretFields: [secret({ name })] as CredentialCard['secretFields'], tokenPattern: 'fx-[a-z]+' });
  const f = server({ cards: [shown] });
  const tokenPaste = vi.fn(async () => ({ ok: true as const, value: { status: 'saved' as const, pluginId, target: 'fixture' } })) as unknown as NonNullable<StudioApiPort['tokenPaste']>;
  expect(await save({ f, row: stale(shown), values: { [name]: 'fx-key' }, tokenPaste })).toEqual({ ok: true });
  expect(tokenPaste).toHaveBeenCalledWith(expect.objectContaining({ request: { text: 'fx-key' } }));
  expect(f.requests).toEqual([]);
});

it.each([
  { name: 'nothing was saved before', before: [] },
  { name: 'the card was disconnected', before: [{ connectionId: 'fixture', pluginId, status: 'disconnected' as const }] },
  { name: 'a connection with its own name exists', before: [{ connectionId: 'made-earlier', pluginId, status: 'saved' as const }] },
])('keeps one connection when the same key is saved twice from a form that did not reload, and $name', async ({ before }) => {
  const shown = card();
  const f = server({ cards: [shown], connections: [...before] });
  for (let time = 0; time < 2; time++) expect(await save({ f, row: stale(shown), values: { token: 'fixture-key' } })).toEqual({ ok: true });
  expect(f.connections.filter(row => row.status === 'saved')).toHaveLength(1);
  expect(new Set(f.requests.map(request => request.connectionId)).size).toBe(1);
});

it('never replaces a sign-in with a key when one plugin offers both', async () => {
  const shown = card({ target: 'fixture-token' });
  const f = server({ cards: [shown, card({ saveKind: 'oauth', target: 'fixture', secretFields: undefined })], connections: [{ connectionId: 'signed-in', pluginId, status: 'saved' }] });
  expect(await save({ f, row: stale(shown), values: { token: 'fixture-key' } })).toEqual({ ok: true });
  expect(f.requests[0]!.connectionId).toBe('fixture-token');
});

it('says why the server refused, and never repeats the key', async () => {
  const shown = card();
  const row = stale(shown);
  expect(await save({ f: server({ cards: [shown], refuse: 'This key has expired.' }), row, values: { token: 'fixture-key' } }))
    .toEqual({ ok: false, message: 'This key has expired. Refresh before another submission.' });
  expect(await save({ f: server({ cards: [shown], refuse: 'Bad key fixture-key' }), row, values: { token: 'fixture-key' } }))
    .toEqual({ ok: false, message: 'Connection could not be saved. Refresh before another submission.' });
  const form = card({ saveKind: 'app-credentials', secretFields: [secret({ name: 'appSecret' })] as CredentialCard['secretFields'], fields: [{ name: 'appId', label: 'App', hint: '', required: true, type: 'integer' }] as CredentialCard['fields'] });
  const f = server({ cards: [form] });
  expect(await save({ f, row: stale(form), values: { appId: 'twelve', appSecret: 'x' } })).toEqual({ ok: false, message: 'Enter valid credentials and whole-number integer fields.' });
  expect(f.requests).toEqual([]);
});
