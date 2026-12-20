import { localAccessGetTool, localAccessSetTool, localAccessStatusSchema, parseBoundary } from '@open-marketing/contracts';
import { z } from 'zod';
import type { LocalAccessSettings } from '../composition/local-access-settings.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { toolInputSchema } from '../om-tool-schema.js';
import { serviceDefinition } from './service-definition.js';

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
        description: `Lock or open access to local apps.
Use when: You want to change the assistant's access to local apps on this computer.
Don't use when: You only want to see the current setting — use settings.local_access.get.
Arguments: Choose locked or open.
Returns: An object with localAccess confirming the saved setting.
Side effects: Updates the local access preference.
Fails when: The setting is invalid (invalid_input).`,
        policy: 'write', sideEffects: 'local-preference', effects: ['write'], revision: '2',
        inputSchema: toolInputSchema({ schema: localAccessStatusSchema }),
        parse: ({ input }) => parseBoundary({ schema: localAccessStatusSchema, input }),
        async invoke({ input }) {
            const parsed = parseBoundary({ schema: localAccessStatusSchema, input });
            return parsed.ok ? settings.set(parsed.value) : parsed;
        },
    }];
}
