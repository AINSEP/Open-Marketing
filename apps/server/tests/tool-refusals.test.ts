import { META_TOOLS } from '@jini-ai/mcp';
import { createMemoryConfirmationExchange } from '@open-marketing/safety';
import { parseBoundary, type CallContext } from '@open-marketing/contracts';
import { z } from 'zod';
import { expect, it } from 'vitest';
import type { WorkTrace } from '../src/composition/work-trace.js';
import { createOmTools, toolInputSchema } from '../src/om-tools.js';
import type { OmToolDefinition } from '../src/om-tool-types.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' },
    principal: { kind: 'owner', ownerId: 'owner' }, runId: 'run', traceId: 'trace', correlationId: 'correlation' };

const schema = z.strictObject({ text: z.string() });
const failing: OmToolDefinition = { name: 'om_fixture_read', capability: 'Fixture', description: 'Fixture read', effects: ['read'],
    policy: 'read', revision: '1', inputSchema: toolInputSchema({ schema }),
    parse: input => parseBoundary({ schema, input: input.input }),
    invoke: async () => ({ ok: false, error: { code: 'unavailable', message: 'Fixture failure', retryable: false } }) };

function fixture({ definitions = [] }: { definitions?: readonly OmToolDefinition[] } = {}) {
    let now = 1_000_000, sequence = 0;
    const clock = { now: () => now };
    const names: (string | undefined)[] = [];
    const outcomes: string[] = [];
    const trace: WorkTrace = async (required, optional) => {
        names.push(optional?.label);
        const result = await required.run();
        outcomes.push(result.ok ? 'completed' : result.error.code);
        return result;
    };
    const tools = createOmTools({ clock, trace, observer: { observe() {} }, authorize: () => ({ ok: true, value: undefined }),
        confirmations: createMemoryConfirmationExchange({ clock, ids: { next: () => 'id-' + String(++sequence) },
            async recordAnswer() { return { ok: true, value: undefined }; } }),
        definitions: async () => ({ ok: true, value: definitions }) });
    const call = ({ name, input }: { name: string; input: Record<string, unknown> }) =>
        tools.model.call({ callContext: context, operationId: 'operation', name, input });
    return { tools, names, outcomes, call, wait: () => { now += 60_000; } };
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

it('records one row for a known tool request refused for its input', async () => {
    const f = fixture({ definitions: [failing] });
    const reply = await f.call({ name: META_TOOLS.execute, input: { toolId: failing.name, input: { text: 1 } } });
    expect(reply.isError).toBe(true);
    expect(f.names).toEqual([failing.name]);
    expect(f.outcomes).not.toEqual(['completed']);
});

it('records one row, not two, when the tool itself runs and fails', async () => {
    const f = fixture({ definitions: [failing] });
    await f.call({ name: META_TOOLS.execute, input: { toolId: failing.name, input: { text: 'x' } } });
    expect(f.names).toEqual([failing.name]);
    expect(f.outcomes).toEqual(['unavailable']);
});

it('records one row when a check refuses the request before the tool starts', async () => {
    const refused: OmToolDefinition = { ...failing,
        preflight: async () => ({ ok: false, error: { code: 'forbidden', message: 'Fixture refusal', retryable: false } }) };
    const f = fixture({ definitions: [refused] });
    await f.call({ name: META_TOOLS.execute, input: { toolId: refused.name, input: { text: 'x' } } });
    expect(f.names.filter(name => name === refused.name)).toEqual([refused.name]);
    expect(f.outcomes).toContain('forbidden');
});
