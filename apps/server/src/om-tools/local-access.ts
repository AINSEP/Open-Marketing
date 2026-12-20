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
    return [serviceDefinition({ name: localAccessGetTool, capability: `Read whether access to local apps is locked or open.
Use when: You need to know the current local access setting before asking the owner to change it.
Don't use when: You already know the setting and want to change it — use settings.local_access.set instead.
Arguments: This tool reads the current local device setting.
Returns: An object with localAccess set to locked or open.
Side effects: None; read-only.
Fails when: The request includes unexpected input for the local access lookup (invalid_input)`, policy: 'read',
        schema: z.strictObject({}), outputSchema: localAccessStatusSchema,
        async invoke() { return { ok: true, value: { localAccess: settings.mode() } }; } }), {
        name: localAccessSetTool, capability: 'Change Local access',
        description: `Lock local app access or request owner approval to open it.
Use when: You want to change the assistant's access to local apps on this computer.
Don't use when: You only want to see the current setting — use settings.local_access.get instead.
Arguments: Choose locked to restrict access or open to stage the owner's exact approval.
Returns: An object with localAccess confirming the setting after the change succeeds.
Side effects: Updates the local access preference. Opening requires owner approval and does not itself interact with local apps.
Fails when: Access is already open (conflict), the setting is invalid (invalid_input), or opening lacks owner approval (forbidden).`,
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
