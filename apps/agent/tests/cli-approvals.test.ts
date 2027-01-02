/** Which personal-tool calls raise an Open Marketing card on a full-access CLI run. Scripted only. */
import { expect, it, vi } from 'vitest';
import { META_TOOLS } from '@jini-ai/mcp';
import { agentActionApprovalName } from '@open-marketing/contracts';
import { createCliApprovals } from '../src/runtime/cli-approvals.js';

function fixture(status = 'cancelled') {
 const executeTool = vi.fn(async () => ({ toolCallId: 'approval', content: JSON.stringify({ status }), isError: false }));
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
 const destructive = toolName === 'table_operation';
 const expected = { action: 'personal_tool', title: 'Run ' + toolName + ' on personal?',
  description: 'The assistant wants to run this with exactly the values below. Nothing runs until you allow it.',
  warning: destructive ? 'personal marks this tool as destructive: it can delete or overwrite data, and that may not be undoable.' : 'This can change things in personal.',
  details: [{ label: 'Service', value: 'personal' }, { label: 'Tool', value: toolName },
   ...(destructive ? [{ label: 'Operation', value: 'delete' }, { label: 'Table', value: 'leads' }] : [{ label: 'Prompt', value: 'a launch banner' }])] };
 expect(f.executeTool.mock.calls).toEqual([[{ signal: expect.any(AbortSignal), call: {
  id: expect.stringMatching(/^approval-/), name: META_TOOLS.execute, input: { toolId: agentActionApprovalName, input: expected },
 } }]]);
 await expect(fixture('approved').ask({ toolName, input })).resolves.toEqual({ approved: true });
});

it('runs a read without a card', async () => {
 const f = fixture();
 await expect(f.ask({ toolName: 'table_operation', input: { operation: 'list', table: 'leads' } })).resolves.toEqual({ approved: true });
 expect(f.executeTool).not.toHaveBeenCalled();
});
