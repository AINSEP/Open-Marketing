import { expect, it } from 'vitest';
import { modelProtocols } from '../src/model-protocols.js';

// Regression 2026-12-17: Jini's OpenAI client sends max_tokens for every model outside GPT-5/o-series
// (SubQ, GPT-4.1, gateways), and the broker refused those requests with a 400, so the run ended "unavailable".
const base = { stream: true, stream_options: { include_usage: true }, messages: [{ role: 'user', content: 'hi' }] };
const schema = modelProtocols.openai.requestSchema;

it('accepts the legacy max_tokens field that OpenAI-compatible models use', () => {
    expect(schema.safeParse({ ...base, model: 'subq-savant-1.4', max_tokens: 4096 }).success).toBe(true);
});

it('still accepts max_completion_tokens for GPT-5 and o-series models', () => {
    expect(schema.safeParse({ ...base, model: 'gpt-5.2', max_completion_tokens: 4096 }).success).toBe(true);
});

it('refuses a request with neither or both token limits', () => {
    expect(schema.safeParse({ ...base, model: 'subq-savant-1.4' }).success).toBe(false);
    expect(schema.safeParse({ ...base, model: 'gpt-5.2', max_tokens: 1, max_completion_tokens: 1 }).success).toBe(false);
});
