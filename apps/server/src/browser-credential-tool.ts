import { browserRefusal, browserTabIdSchema, idSchema, parseBoundary } from '@open-marketing/contracts';
import type { CallContext, CredentialCard, Outcome } from '@open-marketing/contracts';
import type { BrowserService } from '@open-marketing/browser';
import { z } from 'zod';
import { saveConnection } from './integration-connection-card.js';
import type { CredentialCardManifest } from './integration-credential-cards.js';
import { localFailure } from './composition/local-auth.js';
import { toolInputSchema } from './om-tool-schema.js';
import type { OmToolDefinition } from './om-tool-types.js';

const locator = z.union([
    z.strictObject({ selector: z.string().trim().min(1).max(512).refine(value => !value.includes('>>')).describe('Exact CSS selector for the credential field.') }),
    z.strictObject({ label: z.string().trim().min(1).max(256).describe('Exact visible label of the field.') }),
]);
const fieldSchema = z.strictObject({ field: idSchema.describe('Declared field name in the plugin credential form.'), element: locator.describe('Selector or field label identifying the element.') });
const inputSchema = fieldSchema.extend({
    pluginId: idSchema.describe('Installed plugin whose credential form will receive the values.'), tabId: browserTabIdSchema,
    origin: z.url({ protocol: /^https?$/ }).max(512).refine(value => URL.canParse(value) && new URL(value).origin === value).describe('Exact expected HTTP or HTTPS origin of the open tab.'),
    additionalFields: z.array(fieldSchema).max(15).optional().describe('Other required entries in the same plugin credential form.'),
});
type Input = z.infer<typeof inputSchema>;
type Dependencies = { service: Pick<BrowserService, 'captureCredential' | 'checkCredentialCapture'>; custody: Parameters<typeof saveConnection>[0]['dependencies'];
    readCredentialCards(input: { context: CallContext; pluginId: string }): Promise<Outcome<CredentialCardManifest>> };

/** Match exactly one installed credential form and require all of its mandatory fields in one save. */
function matchesCard({ card, names }: { card: CredentialCard; names: ReadonlySet<string> }): boolean {
    if (card.saveKind === 'oauth') return false;
    const declared = [...(card.fields ?? []), ...(card.secretFields ?? [])];
    return [...names].every(name => declared.some(field => field.name === name))
        && declared.every(field => !field.required || names.has(field.name));
}

async function cardFor({ dependencies, context, input, fields }: {
    dependencies: Dependencies; context: CallContext; input: Input; fields: readonly z.infer<typeof fieldSchema>[];
}): Promise<Outcome<CredentialCard>> {
    const names = new Set(fields.map(field => field.field));
    const manifest = await dependencies.readCredentialCards({ context, pluginId: input.pluginId });
    if (!manifest.ok) return localFailure({ code: 'unavailable', message: 'Installed credential form unavailable' });
    const cards = manifest.value.credentialCards.filter(card => card.pluginId === input.pluginId && matchesCard({ card, names }));
    if (names.size !== fields.length || cards.length !== 1)
        return localFailure({ code: 'invalid_input', message: 'Supply unique declared fields from one installed credential form, including every required field' });
    return { ok: true, value: cards[0]! };
}

function fieldValue({ card, field, value }: { card: CredentialCard; field: string; value: string }): string | number {
    const integer = card.saveKind === 'app-credentials' && card.fields?.some(item => item.name === field && item.type === 'integer');
    return integer && /^-?\d+$/.test(value) ? Number(value) : value;
}

/** The driver supplies values only to the sealed card ingress. */
async function capture({ dependencies, context, input, signal }: {
    dependencies: Dependencies; context: CallContext; input: Input; signal: AbortSignal;
}): Promise<Outcome<{ saved: boolean; field: string }>> {
    const owner: CallContext = { ...context, principal: { kind: 'owner', ownerId: context.scope.ownerId } };
    const fields = [input, ...(input.additionalFields ?? [])];
    const card = await cardFor({ dependencies, context: owner, input, fields });
    if (!card.ok) return card;
    const result = await dependencies.service.captureCredential({ context, tabId: input.tabId, origin: input.origin,
        elements: fields.map(field => field.element),
        async seal({ values }, options) {
            if (values.length !== fields.length) return localFailure({ message: 'Browser returned an incomplete credential' });
            const answers = Object.fromEntries(fields.map(({ field }, index) => [field, fieldValue({ card: card.value, field, value: values[index]! })]));
            try {
                await saveConnection({ dependencies: dependencies.custody, context: owner, card: card.value, values: answers, signal: options?.signal ?? signal });
                return { ok: true, value: undefined };
            } catch {
                return localFailure({ message: 'Credential save could not be confirmed. Check integration status.' });
            }
        } }, { signal });
    if (result.ok || result.error.message.startsWith('browser.stale_ref'))
        return { ok: true, value: { saved: result.ok, field: input.field } };
    return result;
}

export function browserCredentialTool(dependencies: Dependencies): OmToolDefinition {
    return {
        name: 'om_browser_capture_credential', policy: 'write', ownerOnly: true, sideEffects: 'local', effects: ['write'], revision: '1',
        capability: 'Sealed browser credential capture', inputSchema: toolInputSchema({ schema: inputSchema }),
        description: `Save a credential from a browser tab directly into a plugin connection.
Use when: The owner has authorized saving fields that are available on the expected site, and you have its installed credential form.
Don't use when: The owner still needs to enter a password or code — use om_browser_handoff instead.
Arguments: Identify fields by selector or label without supplying credential values. Match the installed form and use additionalFields for all remaining required fields.
Returns: An object with saved and field. Verify the connection separately if the save cannot be confirmed.
Side effects: Saves the field values through sealed connection storage. It never returns credential values to the caller.
Fails when: The form fields are missing or ambiguous (invalid_input), the tab or site is forbidden (forbidden), or the credential cannot be saved (unavailable).`,
        parse: ({ input }) => parseBoundary({ schema: inputSchema, input }),
        preflight: async ({ context, input, signal }) => {
            const parsed = parseBoundary({ schema: inputSchema, input });
            if (!parsed.ok) return parsed;
            const { tabId, origin } = parsed.value;
            return dependencies.service.checkCredentialCapture({ context, tabId, origin }, { signal });
        },
        async invoke({ context, input, signal }) {
            if (context.principal.kind === 'service') return browserRefusal({ reason: 'attended_only' });
            const parsed = parseBoundary({ schema: inputSchema, input });
            if (!parsed.ok) return parsed;
            try {
                return await capture({ dependencies, context, input: parsed.value, signal: signal ?? new AbortController().signal });
            } catch {
                return localFailure({ message: 'Browser credential capture unavailable' });
            }
        },
        search: { keywords: ['save login field', 'sealed credential', 'visible browser field', 'plugin connection'],
            queries: ['Can you save this browser field to the plugin connection?', 'Save the credential I have open in the browser.'] },
    };
}
