import { localAccessGetTool, localAccessSetTool, localAccessStatusSchema, parseBoundary } from '@open-marketing/contracts';
import { z } from 'zod';
import type { LocalAccessSettings } from '../composition/local-access-settings.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { toolInputSchema } from '../om-tool-schema.js';
import { serviceDefinition } from './service-definition.js';

export function localAccessDefinitions({ settings }: { settings?: LocalAccessSettings }): OmToolDefinition[] {
    if (!settings) return [];
    return [serviceDefinition({ name: localAccessGetTool, capability: 'Read the Local access setting', policy: 'read',
        schema: z.strictObject({}), outputSchema: localAccessStatusSchema,
        async invoke() { return { ok: true, value: { localAccess: settings.mode() } }; } }), {
        name: localAccessSetTool, capability: 'Change Local access',
        description: 'Lock or open access to local apps. Returns the local access state.',
        policy: 'write', sideEffects: 'local-preference', effects: ['write'], revision: '2',
        inputSchema: toolInputSchema({ schema: localAccessStatusSchema }),
        parse: ({ input }) => parseBoundary({ schema: localAccessStatusSchema, input }),
        async invoke({ input }) {
            const parsed = parseBoundary({ schema: localAccessStatusSchema, input });
            return parsed.ok ? settings.set(parsed.value) : parsed;
        },
    }];
}
