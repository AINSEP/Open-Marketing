import { randomUUID } from 'node:crypto';
import { CommandRefusal, META_TOOLS } from '@jini-ai/mcp';
import { z } from 'zod';
import type { CallContext } from '@open-marketing/contracts';
import type { OmTools } from '../om-tool-types.js';

type Reply = Awaited<ReturnType<OmTools['model']['call']>>;
type Page = { resultId: string; offset: number; nextOffset: number | null; totalChars: number; text: string; next?: string };

/** The read-only command that returns the next page of a saved discovery reply. */
export const resultPageCommandId = 'read_result_page';
/** Replies above this many UTF-8 bytes are paged: the agent accepts at most 64 KiB of JSON per tool result. */
const inlineBytes = 60 * 1024;
/** 16,000 characters stay under 64 KiB after JSON escaping, even for three-byte characters. */
const pageChars = 16000;
/** Memory guard only: the oldest saved reply is dropped first; no reply is ever refused for its size. */
const savedReplies = 32;
const discoveryTools: ReadonlySet<string> = new Set([META_TOOLS.describe, META_TOOLS.search]);
const pageInputSchema = z.strictObject({ resultId: z.string().min(1), offset: z.number().int().min(0).optional() });

/** Large describe_tool and search_tools replies (a vendor schema can be hundreds of KiB) are saved for
 * their caller and read in pages, so no tool schema or description is shortened.
 * @example const pages = createResultPages({}); pages.project({ owner, name, reply });
 */
export function createResultPages(optional: { newId?: () => string } = {}) {
    const newId = optional.newId ?? randomUUID;
    const saved = new Map<string, { owner: string; text: string }>();
    return {
        command: pageCommand(),
        owner: ownerOf,
        has: ({ owner }: { owner: string }) => [...saved.values()].some(entry => entry.owner === owner),
        project(required: { owner: string; name: string; reply: Reply }): Reply {
            const text = replyText(required);
            if (text === undefined) return required.reply;
            const resultId = newId();
            saved.set(resultId, { owner: required.owner, text });
            const oldest = saved.keys().next().value;
            if (saved.size > savedReplies && oldest !== undefined) saved.delete(oldest);
            return { content: [{ type: 'text', text: JSON.stringify(pageOf({ resultId, text, offset: 0 })) }] };
        },
        read(required: { owner: string; input: unknown }) {
            const input = pageInputSchema.safeParse(required.input);
            const entry = input.success ? saved.get(input.data.resultId) : undefined;
            const offset = input.data?.offset ?? 0;
            if (!input.success || !entry || entry.owner !== required.owner || offset > entry.text.length)
                throw new CommandRefusal({ code: 'invalid_input', message: 'That saved result is not available. Call describe_tool or search_tools again.' });
            return { status: 'completed' as const, output: pageOf({ resultId: input.data.resultId, text: entry.text, offset }) };
        },
    };
}

/** Pages belong to one caller: its workspace and principal (an agent principal names its run). */
function ownerOf(context: CallContext): string {
    return JSON.stringify([context.scope, context.principal]);
}

/** Only successful discovery replies above the agent's JSON bound are saved; everything else passes unchanged. */
function replyText(required: { name: string; reply: Reply }): string | undefined {
    if (!discoveryTools.has(required.name) || required.reply.isError) return undefined;
    const text = required.reply.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n');
    return Buffer.byteLength(text, 'utf8') > inlineBytes ? text : undefined;
}

function pageOf(required: { resultId: string; text: string; offset: number }): Page {
    const { resultId, text, offset } = required;
    const end = Math.min(text.length, offset + pageChars);
    const nextOffset = end < text.length ? end : null;
    const next = nextOffset === null ? undefined
        : `The reply is too large for one message. Join the text of every page in order. Next page: ${META_TOOLS.executeReadonly} with ${JSON.stringify({ toolId: resultPageCommandId, input: { resultId, offset: nextOffset } })}.`;
    return { resultId, offset, nextOffset, totalChars: text.length, text: text.slice(offset, end), ...(next ? { next } : {}) };
}

function pageCommand() {
    return { id: resultPageCommandId, readOnly: true, revision: '1',
        metadata: { search: { queries: ['Read the next page of a saved tool result.'] } },
        description: 'Read the next page of a large describe_tool or search_tools reply. Use the resultId and offset from the previous page.',
        input: { type: 'object', additionalProperties: false, required: ['resultId'], properties: {
            resultId: { type: 'string', description: 'resultId from the previous page.' },
            offset: { type: 'integer', minimum: 0, description: 'nextOffset from the previous page.' } } } };
}
