import { idSchema, parseBoundary, toolCallSchema, toolDescriptorSchema, toolSearchSchema, type Outcome, type ToolDescriptor } from '@open-marketing/contracts';
import { toolInputSchema } from '../om-tool-schema.js';
import { z } from 'zod';
import type { OmToolDefinition } from '../om-tool-types.js';

/** Wire projection deliberately omits invocation callbacks and server configuration. */
export function descriptor(required: { definition: OmToolDefinition }): ToolDescriptor {
    const { name, description, inputSchema, effects, unavailableReason } = required.definition;
    const detail = unavailableReason ? ('Unavailable — ' + unavailableReason + '\n' + description).slice(0, 4096) : description;
    return toolDescriptorSchema.parse({ name, description: detail, inputSchema, effects });
}

/** Bounded substring search with exact installed-package matches first, preserving catalog order within each group.
 * @complexity O(n * q) time, O(n) references; n <=1100 definitions, query <=1024 characters.
 */
export function listOmTools(required: { definitions: readonly OmToolDefinition[]; query?: string; limit: number }): Outcome<readonly ToolDescriptor[]> {
    const parsed = parseBoundary({ schema: toolSearchSchema, input: { query: required.query, limit: required.limit } });
    if (!parsed.ok) return parsed;
    const query = searchText({ value: parsed.value.query ?? '' });
    const words = query.split(' ').filter(Boolean);
    const exact: OmToolDefinition[] = [];
    const matching: OmToolDefinition[] = [];
    const unavailable: OmToolDefinition[] = [];
    for (const tool of required.definitions) {
        const source = tool.sourcePackage;
        const text = searchText({ value: [tool.name, tool.description, source?.id, source?.name].join(' ') });
        if (!words.every(word => text.includes(word))) continue;
        if (tool.unavailableReason && query) { unavailable.push(tool); continue; }
        const ranked = source && [source.id, source.name].some(value => searchText({ value }) === query) ? exact : matching;
        ranked.push(tool);
    }
    const items = [...exact, ...matching, ...unavailable].slice(0, parsed.value.limit).map(definition => descriptor({ definition }));
    return { ok: true, value: items };
}

function searchText(required: { value: string }): string {
    return required.value.toLowerCase().replace(/[\s-]+/g, ' ').trim();
}

/** Model sees only three discovery tools; execute_tool's policy is always the target's policy. */
export const discoveryTools: readonly ToolDescriptor[] = [
    { name: 'search_tools', description: 'Find OM tools or skills by name or description. Search for om-playbook for workflow guidance or site_guide for built-in help. Search for om_browser_ to drive the owner’s browser when an API or connection is missing, including sign-up, credential setup and reads of the owner’s own data. Limit defaults to 25 and accepts 1–100. A specific query can return unavailable tools with the reason.',
        effects: ['read'], inputSchema: toolInputSchema({ schema: toolSearchSchema }) },
    { name: 'describe_tool', description: 'Read a tool schema or availability reason when search_tools did not supply it. Unknown tools return a typed failure.',
        effects: ['read'], inputSchema: toolInputSchema({ schema: z.strictObject({ name: idSchema }) }) },
    { name: 'execute_tool', description: 'Pass { name, operationId, input } using the discovered tool name and its exact input. The outer operationId identifies the OM call and must stay stable across retries. For federated mcp_ tools, pass input as { operationId, arguments }. The nested operationId identifies the federated invocation for idempotency, and arguments holds the tool parameters. Spending, posting, sending and deleting may wait for an exact owner card. Completion returns the actual output.',
        effects: ['write'], inputSchema: toolInputSchema({ schema: toolCallSchema }) },
];
