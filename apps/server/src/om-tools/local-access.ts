import { localAccessGetTool, localAccessSetTool, localAccessStatusSchema, parseBoundary } from '@open-marketing/contracts';
import { z } from 'zod';
import { localFailure } from '../composition/local-auth.js';
import type { LocalAccessSettings } from '../composition/local-access-settings.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { toolInputSchema } from '../om-tool-schema.js';
import { serviceDefinition } from './service-definition.js';

function isUnlock({ input }: { input: unknown }): boolean {
    return localAccessStatusSchema.safeParse(input).data?.localAccess === 'open';
}

export function localAccessDefinitions({ settings }: { settings?: LocalAccessSettings }): OmToolDefinition[] {
    if (!settings) return [];
    return [serviceDefinition({ name: localAccessGetTool, capability: 'Read the Local access setting', policy: 'read',
        schema: z.strictObject({}), outputSchema: localAccessStatusSchema,
        async invoke() { return { ok: true, value: { localAccess: settings.mode() } }; } }), {
        name: localAccessSetTool, capability: 'Change Local access',
        description: 'Set Local access to locked immediately, or request the owner’s approval to open access to apps on this computer.',
        policy: 'write', sideEffects: 'local-preference', effects: ['write'], revision: '1',
        requiresExactApproval: isUnlock, inputSchema: toolInputSchema({ schema: localAccessStatusSchema }),
        parse: ({ input }) => parseBoundary({ schema: localAccessStatusSchema, input }),
        async preflight({ input }) {
            if (isUnlock({ input }) && settings.mode() === 'open')
                return localFailure({ code: 'conflict', message: 'Local access is already open' });
            return { ok: true, value: undefined };
        },
        async invoke({ context, input, reviewed }) {
            const parsed = parseBoundary({ schema: localAccessStatusSchema, input });
            if (!parsed.ok) return parsed;
            if (parsed.value.localAccess === 'open' && !confirmedUnlock({ owner: context.principal.kind === 'owner', reviewed }))
                return localFailure({ code: 'forbidden', message: 'Opening local access requires owner approval' });
            return settings.set(parsed.value);
        },
    }];
}

function confirmedUnlock({ owner, reviewed }: { owner: boolean; reviewed: Parameters<OmToolDefinition['invoke']>[0]['reviewed'] }): boolean {
    return owner && reviewed?.arguments.tool === localAccessSetTool && isUnlock({ input: reviewed.arguments.input });
}
