import { expect, it } from 'vitest';
import * as wire from '../src/index.js';

const card = { cardId: 'card', operationId: 'op', argumentsDigest: 'a'.repeat(64), arguments: { tool: 'example' },
  allowedChoices: ['allow', 'cancel'], expiresAt: 100, classification: 'write' };
const addon = { id: 'guide', kind: 'skill', name: 'Guide', description: '', version: 'v1', enabled: true, revision: 'r1' };
const context = { settings: { mode: 'model', model: 'test-model', connectionId: 'test-connection' }, messages: [] };
const window = { start: 0, end: 366 * 86400000 };
const common = { complete: true, timezone: 'UTC', observedAt: 3 };
const exampleRow = { channel: 'Search', visitors: 30, detail: 'Organic' };
const salesRow = { currency: 'USD', grossMicros: '2', refundsMicros: '5', netMicros: '-3', orders: 1, newCustomers: 1 };

it('round trips optional review copy separately from exact arguments and rejects invalid facts', () => {
  const copy = { reviewTitle: 'Check the change', reviewFacts: [{ label: 'Account', value: 'Workspace account' }] };
  expect(wire.confirmationCardSchema.parse(card)).toEqual(card);
  expect(wire.confirmationCardSchema.parse({ ...card, ...copy })).toEqual({ ...card, ...copy });
  expect(wire.confirmationCardSchema.safeParse({ ...card, reviewTitle: 'x'.repeat(101) }).success).toBe(false);
  expect(wire.confirmationCardSchema.safeParse({ ...card, reviewFacts: Array(7).fill(copy.reviewFacts[0]) }).success).toBe(false);
  expect(wire.confirmationCardSchema.safeParse({ ...card, reviewFacts: [{ label: '', value: 'ok', extra: true }] }).success).toBe(false);
});

it('allows a 6,144-byte required guide inside, not in addition to, the existing context cap', () => {
  const requiredGuide = 'é'.repeat(3072);
  expect(wire.assistantContextSchema.parse({ ...context, requiredGuide })).toEqual({ ...context, requiredGuide });
  expect(wire.assistantContextSchema.safeParse({ ...context, requiredGuide: requiredGuide + 'a' }).success).toBe(false);
  const messages = [{ id: 'm1', role: 'user', text: 'x'.repeat(64000) }, { id: 'm2', role: 'user', text: 'x'.repeat(64000) }];
  expect(wire.assistantContextSchema.safeParse({ ...context, messages }).success).toBe(true);
  expect(wire.assistantContextSchema.safeParse({ ...context, requiredGuide, messages }).success).toBe(false);
});

it('accepts only a true required add-on flag and translates a declarative plugin-token card', () => {
  expect(wire.addonSummarySchema.parse({ ...addon, required: true })).toEqual({ ...addon, required: true });
  expect(wire.addonSummarySchema.safeParse({ ...addon, required: false }).success).toBe(false);
  const tokenCard = { target: 'token', title: 'Token', label: 'Token', category: 'Mail', intro: 'Add a token',
    usedFor: [], helpUrl: 'https://example.test/help', helpLabel: 'Help', baseUrl: 'https://example.test',
    secretFields: [{ name: 'token', label: 'Token', required: true }], saveKind: 'agent-plugin-token' };
  expect(wire.cardSchema.parse(tokenCard).saveKind).toBe('plugin-secret');
});

it('round trips typed cancellation details and refuses foreign fields', () => {
  const payload = { effectExposure: 'unverified', usage: { inputTokens: 1, costUsdMicros: '0' } };
  expect(wire).toHaveProperty('cancelledPayloadSchema');
  expect(wire.cancelledPayloadSchema.parse(payload)).toEqual(payload);
  expect(wire.cancelledPayloadSchema.parse({})).toEqual({});
  expect(wire.cancelledPayloadSchema.safeParse({ effectExposure: 'finished' }).success).toBe(false);
  expect(wire.cancelledPayloadSchema.safeParse({ ...payload, extra: 1 }).success).toBe(false);
});

it('accepts an opaque handle for fill, not a handle combined with plaintext', () => {
  const field = { ref: 'r1', credentialHandle: 'local-handle' };
  const action = { kind: 'fill_form', fields: [field] };
  expect(wire.browserActionSchema.parse(action)).toEqual(action);
  expect(wire.browserActionSchema.safeParse({ ...action, fields: [{ ...field, text: 'fixture' }] }).success).toBe(false);
  expect(wire.browserActionSchema.parse({ ...action, fields: [{ ref: 'r1', text: 'plain' }] }).kind).toBe('fill_form');
});

it('registers read-only traffic and sales summaries for bounded windows', () => {
  const ids = ['traffic.summary.v1', 'sales.summary.v1'] as const;
  for (const id of ids) {
    expect(wire.capabilityIdSchema.parse(id)).toBe(id);
    const capability = wire.capabilityCatalog[id];
    expect(capability.requiredEffects).toEqual(['read']);
    expect(capability.input.parse({ window, limit: 1 })).toEqual({ window, limit: 1 });
    expect(capability.input.safeParse({ window: { ...window, end: window.end + 1 } }).success).toBe(false);
    expect(capability.input.safeParse({ window, limit: 51, accountId: 'unbound' }).success).toBe(false);
  }
});

it('keeps provider-distinct visitors even when row counts overlap and validates the reporting envelope', () => {
  expect(wire.capabilityCatalog).toHaveProperty('traffic.summary.v1');
  const schema = wire.capabilityCatalog['traffic.summary.v1'].output;
  const traffic = { ...common, totals: { visitors: 34 }, rows: [exampleRow, { channel: 'Referral', visitors: 15 }] };
  expect(schema.parse(traffic)).toEqual(traffic);
  expect(schema.safeParse({ ...traffic, rows: [exampleRow, exampleRow] }).success).toBe(false);
  expect(schema.safeParse({ ...traffic, rows: [...traffic.rows].reverse() }).success).toBe(false);
  expect(schema.safeParse({ ...traffic, timezone: 'not-a-zone' }).success).toBe(false);
  expect(schema.safeParse({ ...traffic, rows: Array.from({ length: 51 }, (_, i) => ({ ...exampleRow, detail: String(i) })) }).success).toBe(false);
});

it('validates signed net money, explicit currency and unique bounded rows', () => {
  expect(wire.capabilityCatalog).toHaveProperty('sales.summary.v1');
  const schema = wire.capabilityCatalog['sales.summary.v1'].output;
  const sales = { ...common, totals: [salesRow] };
  expect(schema.parse(sales)).toEqual(sales);
  expect(schema.safeParse({ ...sales, totals: [salesRow, salesRow] }).success).toBe(false);
  expect(schema.safeParse({ ...sales, totals: [{ ...salesRow, netMicros: '3' }] }).success).toBe(false);
  expect(schema.safeParse({ ...sales, totals: [{ ...salesRow, grossMicros: '-2', netMicros: '-7' }] }).success).toBe(false);
});

it('bounds and validates inbox results and identifies both possible reply effects', () => {
  expect(wire.capabilityIdSchema.parse('inbox.list.v1')).toBe('inbox.list.v1');
  const list = wire.capabilityCatalog['inbox.list.v1'];
  const reply = wire.capabilityCatalog['inbox.reply.v1'];
  const input = { kinds: ['review'], unrepliedOnly: true, limit: 50 };
  const item = { itemId: 'item', kind: 'review', authorName: 'Reader', text: 'Hello', receivedAt: 2, rating: 5, replied: false,
    permalink: 'https://example.test/item', visibility: 'public' };
  expect(list.requiredEffects).toEqual(['read']);
  expect(list.input.parse(input)).toEqual(input);
  expect(list.output.parse({ items: [item] })).toEqual({ items: [item] });
  expect(list.output.safeParse({ items: Array(51).fill(item) }).success).toBe(false);
  expect(list.output.safeParse({ items: [{ ...item, permalink: 'http://example.test/item' }] }).success).toBe(false);
  expect(reply.requiredEffects).toEqual(['post', 'send']);
  expect(reply.input.parse({ itemId: 'item', operationId: 'op', text: 'Thanks' }).operationId).toBe('op');
  expect(reply.input.safeParse({ itemId: 'item', text: 'Thanks' }).success).toBe(false);
  expect(reply.output.parse({ itemId: 'item', replyRef: 'reply', repliedAt: 3 }).repliedAt).toBe(3);
});
