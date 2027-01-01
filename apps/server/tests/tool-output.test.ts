import { boundedJsonSchema } from '@open-marketing/contracts';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { parseToolOutput } from '../src/om-tools/output-failure.js';

const check = ({ value }: { value: unknown }) => parseToolOutput({ schema: boundedJsonSchema, value }, { sized: true });

it('keeps Calendar events without an end at the host tool-result boundary', () => {
    const event = Object.freeze({ title: 'Open', start: '2026-01-01', end: undefined });
    const complete = { title: 'Closed', start: '2026-01-01', end: '2026-01-02' };
    expect(check({ value: { events: [event, complete] } })).toStrictEqual({ ok: true, value: {
        events: [{ title: 'Open', start: '2026-01-01' }, complete],
    } });
    expect(Object.hasOwn(event, 'end')).toBe(true);
});

it('retains required fields, array, depth, size and non-JSON checks', () => {
    const cycle: Record<string, unknown> = { end: undefined };
    cycle.self = cycle;
    for (const value of [undefined, [undefined], NaN, Infinity, 1n, () => 1, new Date(), cycle, 'x'.repeat(65537)]) {
        expect(check({ value: { end: undefined, items: [value] } }).ok).toBe(false);
    }
    expect(check({ value: undefined }).ok).toBe(false);
    expect(parseToolOutput({ schema: z.strictObject({ end: z.string() }), value: { end: undefined } }).ok).toBe(false);
});
