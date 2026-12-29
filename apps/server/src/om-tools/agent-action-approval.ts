import { agentActionApprovalName, agentActionApprovalSchema, type AgentActionApproval } from '@open-marketing/contracts';
import type { OmToolDefinition } from '../om-tool-types.js';
import { serviceDefinition } from './service-definition.js';

/** The card behind a CLI's own delete or personal MCP call. It performs nothing: the CLI acts only
 * after this completes. Resolved by name alone, so it is not listed for the model to pick. */
export function agentActionApprovalDefinition(): OmToolDefinition {
    const definition = serviceDefinition<AgentActionApproval>({ name: agentActionApprovalName,
        capability: 'Ask the owner before the assistant’s CLI deletes, or uses a personal tool that spends, posts, sends or deletes',
        schema: agentActionApprovalSchema, policy: 'destructive', sideEffects: 'local',
        prepareReview: async ({ value }) => ({ ok: true, value: { reviewTitle: value.title, review: value.description + ' ' + value.warning } }),
        invoke: async () => ({ ok: true, value: { status: 'approved' } }) });
    return { ...definition, exactApproval: true,
        // Jini's card does not say whether a personal tool spends, so it takes the strictest approver rule.
        argumentPolicy: ({ input }) => agentActionApprovalSchema.safeParse(input).data?.action === 'personal_tool' ? 'spend' : 'destructive' };
}
