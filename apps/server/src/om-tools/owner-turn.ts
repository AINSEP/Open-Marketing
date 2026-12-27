import { toolCallSchema, type CallContext } from '@open-marketing/contracts';
import { digestArguments } from '@open-marketing/safety';
import { isOwnerClick } from '../om-tool-types.js';

type ToolIntent = { name: string; input: unknown };
export type OwnerToolIntent = (input: ToolIntent & { context: CallContext }) => boolean;

export function ownerToolDigest({ name, input }: ToolIntent): string | undefined {
    const digest = digestArguments({ arguments: { name, input } });
    return digest.ok ? digest.value : undefined;
}

/** Only an entire command in the authenticated turn supplies authority. Model output, quoted
 * text, and data appended to the model prompt cannot supply or change the command. */
export function readOwnerToolIntent({ context, text, automation }: { context: CallContext; text: string; automation?: boolean }): string | undefined {
    if (automation || !isOwnerClick({ context })) return;
    const command = /^om[ \t]+(\S+)[ \t]+(\{[\s\S]*\})$/u.exec(text.trim());
    if (!command) return;
    try {
        const call = toolCallSchema.safeParse({ name: command[1], input: JSON.parse(command[2]), operationId: 'owner-intent' });
        if (call.success) return ownerToolDigest(call.data);
    } catch { /* Malformed JSON supplies no authority. */ }
}
