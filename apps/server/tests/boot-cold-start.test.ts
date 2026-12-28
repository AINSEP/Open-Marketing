import { expect, it, vi } from 'vitest';
import { startBootRuntime } from '../src/composition/index.js';

const ok = { ok: true, value: undefined } as const;
const listening = { app: { start: async () => ok, stop: async () => ok }, listener: { origin: () => 'http://127.0.0.1:31000' } };

function boot(required: { agent: () => Promise<typeof ok>; addons: () => Promise<typeof ok>; warm: () => Promise<unknown> }) {
    const phases: string[] = [];
    const started = startBootRuntime({ ...listening, agent: { start: required.agent }, resources: { addons: { start: required.addons } },
        warmCliDiscovery: required.warm, setPhase: ({ phase }: { phase: string }) => { phases.push(phase); } } as never);
    return { started, phases };
}

it('starts add-ons while the agent starts, and probes CLIs as soon as the agent answers', async () => {
    const agent = Promise.withResolvers<typeof ok>(); const addons = Promise.withResolvers<typeof ok>();
    const addonsStarted = vi.fn(() => addons.promise); const warm = vi.fn(async () => {});
    const run = boot({ agent: () => agent.promise, addons: addonsStarted, warm });
    await vi.waitFor(() => expect(addonsStarted).toHaveBeenCalledOnce(), { timeout: 200 });
    expect(warm).not.toHaveBeenCalled();
    agent.resolve(ok);
    await vi.waitFor(() => expect(warm).toHaveBeenCalledOnce(), { timeout: 200 });
    addons.resolve(ok);
    expect(await run.started).toEqual({ ok: true, value: 'http://127.0.0.1:31000' });
});

it('waits for both and names the part that failed, and a failed CLI probe does not stop boot', async () => {
    const failed = { ok: false, error: { code: 'unavailable', message: 'no agent', retryable: false } } as never;
    const addons = Promise.withResolvers<typeof ok>(); let finished = false;
    const run = boot({ agent: async () => failed, addons: () => addons.promise, warm: async () => {} });
    void run.started.then(() => { finished = true; });
    await new Promise(resolve => setImmediate(resolve));
    expect(finished).toBe(false);
    addons.resolve(ok);
    expect(await run.started).toBe(failed);
    expect(run.phases.at(-1)).toBe('sandbox agent');
    const quiet = boot({ agent: async () => ok, addons: async () => ok, warm: async () => { throw new Error('probe'); } });
    expect((await quiet.started).ok).toBe(true);
});
