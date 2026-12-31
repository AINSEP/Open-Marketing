/** The approval ports Jini's executor asks before a CLI's native delete, or a personal MCP call that
 * spends, posts, sends or deletes. Each request becomes one Open Marketing approval card in the chat,
 * through the same OM tool call, card events and owner answer as every other card. */
import { META_TOOLS } from '@jini-ai/mcp';
import { createAgentPermissionApprovals } from '@jini-ai/mcp/federation/approvals';
import { agentActionApprovalName, agentActionApprovalSchema } from '@open-marketing/contracts';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { CliTurnRunner } from './model.js';

type ExecuteTool = Parameters<CliTurnRunner['run']>[0]['executeTool'];
type ApprovalRequired = Parameters<typeof createAgentPermissionApprovals>[0];
type Ask = ApprovalRequired['humanConfirm']['ask'];
type CardSpec = Parameters<Ask>[0]['spec'];
interface RunContext { principal: { id: string }; run: { id: string }; signal: AbortSignal }
export interface CliApprovalRun { principalId: string; signal: AbortSignal; executeTool: ExecuteTool }

const approvedReply = z.object({ status: z.literal('approved') });
const notApproved = 'The request was not approved. Do not retry unless the user asks.';

/** @example executor.run(input, { approvals: createCliApprovals({ runFor }) }) */
export function createCliApprovals({ runFor }: { runFor(required: { runId: string }): CliApprovalRun | undefined }) {
 return createAgentPermissionApprovals<RunContext, undefined>({
  surfaceExchanges: undefined,
  contextFor: ({ runId, signal }) => ({ principal: { id: runFor({ runId })?.principalId ?? 'local-owner' }, run: { id: runId }, signal }),
  humanConfirm: { ask: async ({ context, spec }) => {
   const run = runFor({ runId: context.run.id });
   const approved = run ? await askOwner({ run, spec, signal: AbortSignal.any([run.signal, context.signal]) }) : false;
   return approved ? { confirmed: true } : { confirmed: false, result: { message: notApproved } };
  } },
 });
}

/** Anything but an explicit approval refuses the action: a declined, expired or unreadable card. */
async function askOwner({ run, spec, signal }: { run: CliApprovalRun; spec: CardSpec; signal: AbortSignal }): Promise<boolean> {
 const input = approvalInput({ spec });
 if (!input) return false;
 try {
  const reply = await run.executeTool({ call: { id: 'approval-' + randomUUID(), name: META_TOOLS.execute, input: { toolId: agentActionApprovalName, input } }, signal });
  return !reply.isError && typeof reply.content === 'string' && approvedReply.safeParse(JSON.parse(reply.content)).success;
 } catch { /* A missing or malformed reply cannot confirm approval. */ return false; }
}

/** A request too large to show in full is refused: nobody can approve what they cannot read. */
function approvalInput({ spec }: { spec: CardSpec }) {
 return agentActionApprovalSchema.safeParse({ action: spec.toolId === 'native__delete' ? 'delete' : 'personal_tool',
  title: spec.title, description: spec.description, warning: spec.warning,
  details: spec.details.map(({ label, value }) => ({ label, value })) }).data;
}
