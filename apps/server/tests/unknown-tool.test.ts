import { META_TOOLS } from '@jini-ai/mcp';
import { createMemoryConfirmationExchange } from '@open-marketing/safety';
import type { CallContext } from '@open-marketing/contracts';
import { expect, it } from 'vitest';
import type { WorkTrace } from '../src/composition/work-trace.js';
import { createOmTools } from '../src/om-tools.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' },
    principal: { kind: 'owner', ownerId: 'owner' }, runId: 'run', traceId: 'trace', correlationId: 'correlation' };

function fixture() {
    let now = 1_000_000, sequence = 0;
    const clock = { now: () => now };
    const names: (string | undefined)[] = [];
    const trace: WorkTrace = (required, optional) => {
        names.push(optional?.label);
        return required.run();
    };
    const tools = createOmTools({ clock, trace, observer: { observe() {} }, authorize: () => ({ ok: true, value: undefined }),
        confirmations: createMemoryConfirmationExchange({ clock, ids: { next: () => 'id-' + String(++sequence) },
            async recordAnswer() { return { ok: true, value: undefined }; } }),
        definitions: async () => ({ ok: true, value: [] }) });
    const call = ({ name, input }: { name: string; input: Record<string, unknown> }) =>
        tools.model.call({ callContext: context, operationId: 'operation', name, input });
    return { tools, names, call, wait: () => { now += 60_000; } };
}

it('records an unknown tool name once a minute, masked and cut', async () => {
    const f = fixture();
    const gateway = { name: META_TOOLS.execute, input: { toolId: 'send_to_person@example.test' } };
    expect((await f.call(gateway)).isError).toBe(true);
    await f.call(gateway);
    await f.call({ name: 'made_up_' + 'x'.repeat(500), input: {} });
    expect(f.names).toEqual([expect.not.stringContaining('person@example.test'), ('made_up_' + 'x'.repeat(500)).slice(0, 96)]);
    f.wait();
    await f.call(gateway);
    expect(f.names).toHaveLength(3);
});

it('keeps at most twenty new names a minute', async () => {
    const f = fixture();
    for (let index = 0; index < 50; index += 1) await f.call({ name: 'made_up_' + String(index), input: {} });
    expect(f.names).toHaveLength(20);
});

it('records an unknown name sent to direct dispatch, and no name for a known meta tool', async () => {
    const f = fixture();
    await f.call({ name: META_TOOLS.search, input: {} });
    expect(f.names).toEqual([]);
    await f.tools.dispatch({ context, call: { name: 'no_such_tool', input: {}, operationId: 'direct' } });
    expect(f.names).toEqual(['no_such_tool']);
});
