import { expect, it } from 'vitest';
import { createOmModelClient } from '../src/om-client/index.js';
import { executeOmTool } from '../src/runtime/om-tools.js';
import { cliRequest } from './support/cli.js';

// The server's reply shape is pinned in apps/server/tests/om-command-surface.test.ts.
it('gives the model the server reason for a describe_tool call that names no tool', async () => {
    const message = 'id: provide exactly one of id, toolId, tool_id, name';
    const signal = new AbortController().signal;
    const client = createOmModelClient({ serverOrigin: 'http://127.0.0.1:31000', observer: { observe() {} },
        deadline: () => ({ signal, dispose() {} }),
        async fetch(_url, init) {
            return Response.json({ jsonrpc: '2.0', id: JSON.parse(String(init!.body)).id, result: { isError: true,
                structuredContent: { code: 'invalid_input', message }, content: [{ type: 'text', text: 'invalid arguments for describe_tool' }] } });
        } });
    const reply = await executeOmTool({ call: { id: 'provider-call', name: 'describe_tool', input: {} },
        state: { request: cliRequest(), signal, tools: [{ name: 'describe_tool', description: 'Describe', inputSchema: { type: 'object' }, effects: ['read'] }] },
        deps: { client, clock: { now: () => 1000 }, ids: { next: () => 'operation-1' } }, isActive: () => true, emit() {} });
    expect(reply).toEqual({ isError: true, content: JSON.stringify({ code: 'invalid_input', message }) });
});
