import { expect, it, vi } from 'vitest';
import { unsentRequestDetail, type CallContext, type Outcome } from '@open-marketing/contracts';
import { isUnsentRefusal, refusedBeforeJob, unsentRefusal } from '../src/om-tools/unsent-refusal.js';

const context = { scope: { ownerId: 'owner', workspaceId: 'workspace' } } as unknown as CallContext;
const noJob = async (): Promise<Outcome<unknown>> => ({ ok: false, error: { code: 'forbidden', message: 'Operation unavailable', retryable: false } });
const hasJob = async (): Promise<Outcome<unknown>> => ({ ok: true, value: { jobId: 'job' } });
const failure = ({ code }: { code: 'conflict' | 'unavailable' | 'cancelled' }) => ({ ok: false as const, error: { code, message: 'Account is busy', retryable: false } });

it('marks a definite refusal with no job as not sent and keeps its reason', async () => {
    const result = await refusedBeforeJob({ result: failure({ code: 'conflict' }), history: noJob }, { context, operationId: 'first' });
    expect(result).toMatchObject({ ok: false, error: { code: 'conflict', message: `${unsentRequestDetail} Account is busy` } });
    expect(result.ok || isUnsentRefusal({ result })).toBe(true);
});

it('trusts an unavailable refusal only when it was already marked unsent', async () => {
    const marked = unsentRefusal<never>({ result: failure({ code: 'unavailable' }) });
    const result = await refusedBeforeJob({ result: marked, history: noJob }, { context, operationId: 'first' });
    expect(result.ok || isUnsentRefusal({ result })).toBe(true);
});

it.each([
    { name: 'a timeout', code: 'unavailable' as const, history: noJob },
    { name: 'a cancelled call', code: 'cancelled' as const, history: noJob },
    { name: 'a repeat of an operation with a job', code: 'conflict' as const, history: hasJob }
])('leaves $name unknown', async ({ code, history }) => {
    const original = failure({ code });
    const lookup = vi.fn(history);
    const result = await refusedBeforeJob({ result: original, history: lookup }, { context, operationId: 'first' });
    expect(result).toBe(original);
    expect(result.ok || isUnsentRefusal({ result })).toBe(false);
});

it('drops an existing mark when the operation already has a job', async () => {
    const marked = unsentRefusal({ result: failure({ code: 'conflict' }) });
    if (marked.ok) throw new Error('Expected a refusal');
    const result = await refusedBeforeJob({ result: marked, history: hasJob }, { context, operationId: 'first' });
    expect(result).toEqual(marked);
    expect(result.ok || isUnsentRefusal({ result })).toBe(false);
});
