import { expect, it } from 'vitest';
import { z } from 'zod';
import { accountDiscoveryTool, accountDiscoveryResult, adChoicesResult, discoveryConfiguration, assistantRunRequestError } from '../src/index.js';

it('allows discovery before account binding only for the selected connection and scope', () => {
  const scope = { workspaceId: 'workspace', ownerId: 'owner' };
  const connection = { connectionId: 'connection', accountId: null };
  const configuration = { scope, ...connection, pluginDigest: 'a'.repeat(64), settings: {} };
  const call = { context: { scope, principal: { kind: 'owner' as const, ownerId: scope.ownerId }, traceId: 'trace', correlationId: 'correlation' },
    connection, name: 'accounts_discover', operationId: 'op', input: {}, moneyExposure: null, requiredLimit: null };
  expect(discoveryConfiguration({ configuration, call })).toEqual({ ok: true, value: configuration });
  for (const changed of [{ scope: { ...scope, ownerId: 'other' } }, { scope: { ...scope, workspaceId: 'other' } },
    { connectionId: 'other' }, { accountId: 'bound' }]) {
    expect(discoveryConfiguration({ configuration: { ...configuration, ...changed }, call })).toMatchObject({
      ok: false, error: { code: 'forbidden', retryable: false } });
  }
  expect(discoveryConfiguration({ configuration: {}, call })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  const tool = accountDiscoveryTool({ platform: 'Example' });
  expect(tool).toMatchObject({ connectionOnly: true, effects: ['read'] });
  expect(tool.inputSchema.safeParse({ ownerId: 'other' }).success).toBe(false);
});

it('filters before truncation, preserves manager access and never splits a label character', () => {
  const rows = Array.from({ length: 101 }, (_, index) => ({ id: String(index), name: '  ', loginAccountId: 'manager' }));
  const page = accountDiscoveryResult({ rows, hasMore: false });
  expect(page.accounts).toHaveLength(100);
  expect(page.hasMore).toBe(true);
  expect(page.clarification).toContain('ask which one');
  expect(accountDiscoveryResult({ rows, hasMore: false }, { accountId: '100' })).toEqual({
    accounts: [{ accountId: '100', label: '100', loginAccountId: 'manager' }], hasMore: false });
  const label = 'a'.repeat(499);
  expect(adChoicesResult({ rows: [{ id: 'one', name: ' ' + label + '😀' }], hasMore: true }))
    .toEqual({ items: [{ id: 'one', label }], hasMore: true });
});

it('uses prompt guidance first and exposes only bounded field paths for other errors', () => {
  const schema = z.strictObject({ items: z.array(z.object({ count: z.number() })), prompt: z.string().min(1, 'Enter a message') });
  const items = [{ count: 'private value' }];
  expect(assistantRunRequestError({ error: schema.safeParse({ items, prompt: '' }).error! })).toBe('Enter a message');
  expect(assistantRunRequestError({ error: schema.safeParse({ items, prompt: 'ok' }).error! }))
    .toBe('Invalid chat request field (items.0.count). Reload and try again.');
  for (const path of [[], ['private field'], ['a'.repeat(81)]]) {
    const error = new z.ZodError([{ code: 'custom', path, message: 'private value' }]);
    expect(assistantRunRequestError({ error })).toBe('Invalid chat request field (request). Reload and try again.');
  }
});

