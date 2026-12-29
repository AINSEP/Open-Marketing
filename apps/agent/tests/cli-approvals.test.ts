/** Which personal-tool calls raise an Open Marketing card on a full-access CLI run. Scripted only. */
import { expect, it, vi } from 'vitest';
import { createCliApprovals } from '../src/runtime/cli-approvals.js';

function fixture() {
 const executeTool = vi.fn(async () => ({ toolCallId: 'approval', content: JSON.stringify({ status: 'cancelled' }), isError: false }));
 const approvals = createCliApprovals({ runFor: () => ({ principalId: 'owner', signal: new AbortController().signal, executeTool }) });
 const ask = (call: { toolName: string; input: Record<string, unknown> }) => approvals.personalToolApproval.approve(
  { callId: 'call', serverName: 'personal', ...call }, { turnId: 'run', conversationId: 'chat', principalId: 'owner', signal: new AbortController().signal });
 return { ask, executeTool };
}

it.each([
 { title: 'a delete named only in its arguments', toolName: 'table_operation', input: { operation: 'delete', table: 'leads' } },
 { title: 'generic paid media generation', toolName: 'generate_media', input: { prompt: 'a launch banner' } },
])('asks before $title', async ({ toolName, input }) => {
 const f = fixture();
 await expect(f.ask({ toolName, input })).resolves.toMatchObject({ approved: false });
 expect(f.executeTool).toHaveBeenCalledTimes(1);
});

it('runs a read without a card', async () => {
 const f = fixture();
 await expect(f.ask({ toolName: 'table_operation', input: { operation: 'list', table: 'leads' } })).resolves.toEqual({ approved: true });
 expect(f.executeTool).not.toHaveBeenCalled();
});
