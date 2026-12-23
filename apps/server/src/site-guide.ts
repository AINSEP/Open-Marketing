/** Built-in help data, independent of optional playbook activation. No vendor calls. */
import { z } from 'zod';
import { addonListSchema, boundedJsonSchema, callContextSchema, chartProviderListSchema, generationAllowanceSettingsSchema,
    idSchema, integrationListSchema, localAccessGetTool, localAccessStatusSchema, parseBoundary, scopeSchema } from '@open-marketing/contracts';
import type { CallContext, IdPort, Outcome } from '@open-marketing/contracts';
import type { OmTools, OmToolDefinition } from './om-tools.js';
import { toolInputSchema } from './om-tool-schema.js';
import type { SiteGuideTopic } from './site-guide-references.js';
import { localFailure } from './composition/local-auth.js';

/** The playbook's index names the topics, so core only bounds their shape and number. */
const topicId = idSchema;
const topicsMax = 100;
/** A busy screen such as Activity names more than twenty actions. */
const topicToolsMax = 40;
const topicSchema = z.strictObject({ id: topicId, title: z.string().min(1).max(120), summary: z.string().min(1).max(400), explanation: z.string().min(1).max(6000) });
const catalogTopicSchema = topicSchema.extend({ tools: idSchema.array().min(1).max(topicToolsMax) });
const catalogSchema = boundedJsonSchema.pipe(z.strictObject({ version: idSchema, topics: catalogTopicSchema.array().min(1).max(topicsMax) })
    .refine(catalog => new Set(catalog.topics.map(topic => topic.id)).size === catalog.topics.length, 'Duplicate topic IDs'));
/** Identity never comes from guide input. @example { operation: 'explain', topic: 'creative' } */
export const siteGuideInputSchema = z.discriminatedUnion('operation', [
    z.strictObject({ operation: z.literal('overview').describe('List topics covered by the guide.') }),
    z.strictObject({ operation: z.literal('explain').describe('Explain a single topic using workspace facts.'), topic: topicId.describe('Guide topic ID from the overview.') }),
]);
export function siteGuideDefinition({ invoke }: { invoke: OmToolDefinition['invoke'] }): OmToolDefinition {
    return {
        name: 'site_guide', capability: 'How Open Marketing works', description: `Explain how a feature works using the workspace's current setup facts.
Use when: You want help understanding an Open Marketing feature or which step to take next.
Don't use when: You already know what to do and only want a list of tools — use search_tools instead.
Arguments: Choose explain and the relevant topic when known. Use overview to find a topic.
Returns: An overview of topics or one explanation with capabilities, scoped facts and a route when available.
Side effects: None; read-only. Help grants no action authority.
Fails when: The topic or input is invalid (invalid_input) or the guide lookup is cancelled (cancelled).`,
        effects: ['read'], policy: 'read', sideEffects: 'none', revision: '1', inputSchema: toolInputSchema({ schema: siteGuideInputSchema }),
        parse: ({ input }) => {
            const parsed = siteGuideInputSchema.safeParse(input);
            return parsed.success ? { ok: true, value: parsed.data } : localFailure({ code: 'invalid_input', message: 'Invalid guide input' });
        },
        invoke,
    };
}
const factSchema = z.discriminatedUnion('status', [
    z.strictObject({ tool: idSchema, status: z.literal('available'), data: z.json(), truncated: z.boolean() }),
    z.strictObject({ tool: idSchema, status: z.literal('unavailable') }),
]);
type Fact = z.infer<typeof factSchema>;
const capabilitySchema = z.strictObject({ tool: idSchema, status: z.enum(['connected', 'unavailable']) });
const resultSchema = boundedJsonSchema.pipe(z.discriminatedUnion('operation', [
    z.strictObject({ version: idSchema, operation: z.literal('overview'), topics: topicSchema.omit({ explanation: true }).array().max(topicsMax) }),
    z.strictObject({ version: idSchema, operation: z.literal('explain'), topic: topicSchema,
        capabilities: capabilitySchema.array().max(topicToolsMax), facts: factSchema.array().max(3), route: z.enum(['browser', '/addons/agent-plugins', 'settings']).optional() }),
]));
const setupRoutes: Partial<Record<SiteGuideTopic, string>> = { browser: 'browser', 'local-access': 'settings', integrations: '/addons/agent-plugins' };

const factReads: Partial<Record<SiteGuideTopic, readonly string[]>> = {
    'local-access': [localAccessGetTool], workspaces: ['om_workspace_current'], creative: ['om_allowance_get'], settings: ['om_allowance_get'],
    integrations: ['integrations_list'], addons: ['addons_list', 'om_chart_providers_list'], media: ['om_media_list'],
};
type GuideRequest = { context: CallContext; input: unknown; catalog?: unknown; readCatalog?(request: { topic?: SiteGuideTopic }): Promise<unknown>; tools: OmTools; ids: IdPort;
    definitions(required: { context: CallContext }): Promise<Outcome<readonly OmToolDefinition[]>>;
    authorize(required: { context: CallContext }): Outcome<void> };

function guideContent({ catalog, readCatalog, request }: Pick<GuideRequest, 'catalog' | 'readCatalog'> & { request: z.infer<typeof siteGuideInputSchema> }): Promise<unknown> | unknown {
    return readCatalog ? readCatalog({ topic: request.operation === 'explain' ? request.topic : undefined }) : catalog;
}

/** Parse help, read a single topic's fixed projections, then recheck current authority.
 * Missing/invalid help fails independently of server boot; no raw adapter errors escape.
 * @returns Validated overview/explanation or typed input, authority or availability failure.
 * @example await runOmSiteGuide({ context, input: { operation: 'overview' }, catalog, tools, ids, definitions, authorize });
 * @complexity O(c + d) time/space, c <=64 KiB catalog, d <=1100 definitions; <=3 one-page reads.
 */
export async function runOmSiteGuide(required: GuideRequest, options: { signal?: AbortSignal } = {}): Promise<Outcome<unknown>> {
    const context = parseBoundary({ schema: callContextSchema, input: required.context });
    if (!context.ok) return context;
    const authority = required.authorize({ context: context.value });
    if (!authority.ok) return authority;
    if (options.signal?.aborted) return localFailure({ code: 'cancelled', message: 'Guide read cancelled' });
    const input = parseBoundary({ schema: siteGuideInputSchema, input: required.input });
    if (!input.ok) return input;
    const catalog = catalogSchema.safeParse(await guideContent({ ...required, request: input.value }));
    if (!catalog.success) return localFailure({ message: 'Site guide catalog unavailable' });
    const definitions = await required.definitions({ context: context.value });
    if (!definitions.ok) return localFailure({ message: 'Guide capabilities unavailable' });
    const currentAuthority = required.authorize({ context: context.value });
    if (!currentAuthority.ok) return currentAuthority;
    if (options.signal?.aborted) return localFailure({ code: 'cancelled', message: 'Guide read cancelled' });
    const visibleDefinitions = definitions.value.filter(tool => tool.policy !== 'internal');
    const topics = visibleTopics({ topics: catalog.data.topics, definitions: visibleDefinitions });
    if (input.value.operation === 'overview') return parseBoundary({ schema: resultSchema, input: {
        version: catalog.data.version, operation: 'overview', topics: topics.map(({ id, title, summary }) => ({ id, title, summary })) } });
    const selectedTopic = input.value.topic;
    const topic = topics.find(topic => topic.id === selectedTopic);
    if (!topic) return localFailure({ code: 'invalid_input', message: ('Unknown guide topic. Topics: ' + topics.map(({ id }) => id).join(', ')).slice(0, 1024) });
    return explain({ ...required, topic, version: catalog.data.version, visibleDefinitions }, options);
}

/** Hide topics without visible actions and omit sentences pointing at hidden tools.
 * Pure projection of the fixed catalog; unavailable visible bindings remain discoverable.
 * @complexity O(d + c) time/space for <=1100 definitions and <=64 KiB catalog text.
 */
function visibleTopics(required: { topics: z.infer<typeof catalogTopicSchema>[]; definitions: readonly OmToolDefinition[] }): z.infer<typeof catalogTopicSchema>[] {
    const names = new Set(required.definitions.map(tool => tool.name));
    return required.topics.filter(topic => topic.tools.some(name => names.has(name)))
        .map(topic => ({ ...topic, summary: visibleText({ text: topic.summary, names }) || topic.title,
            explanation: visibleText({ text: topic.explanation, names }) || 'Discover the visible tools below for current capabilities.' }));
}

/** Sentence-level omission keeps hidden action pointers out of otherwise visible topics.
 * Tool IDs contain no sentence-separating whitespace; fixed prose is not an authority source.
 * @complexity O(text bytes) time/space; bounded by the validated catalog.
 */
function visibleText(required: { text: string; names: ReadonlySet<string> }): string {
    return required.text.split(/(?<=[.!?])\s+/u).filter(sentence =>
        (sentence.match(/\b(?:om_[a-z_]+|addons_[a-z_]+|integrations_[a-z_]+|page\.[a-z_]+|navigation\.[a-z_]+|assistant_render_ui|settings\.local_access\.[a-z_]+)\b/gu) ?? [])
            .every(name => required.names.has(name))).join(' ');
}

/** Catalog membership is only a binding hint, never proof of vendor readiness or execution. */
async function explain(required: GuideRequest & { topic: z.infer<typeof catalogTopicSchema>; version: string; visibleDefinitions: readonly OmToolDefinition[] }, options: { signal?: AbortSignal }): Promise<Outcome<unknown>> {
    const capabilities = required.visibleDefinitions.filter(tool => required.topic.tools.includes(tool.name))
        .map(tool => ({ tool: tool.name, status: bindingStatus({ tool }) }));
    const facts: Fact[] = [];
    const reads = (factReads[required.topic.id] ?? []).filter(name => required.visibleDefinitions.some(tool => tool.name === name));
    for (const tool of reads) {
        const authority = required.authorize({ context: required.context });
        if (!authority.ok) return authority;
        facts.push(await readFact({ ...required, tool, definitions: required.visibleDefinitions }, options));
    }
    const authority = required.authorize({ context: required.context });
    if (!authority.ok) return authority;
    if (options.signal?.aborted) return localFailure({ code: 'cancelled', message: 'Guide read cancelled' });
    const { tools: _tools, ...topic } = required.topic;
    const route = setupRoutes[topic.id];
    return parseBoundary({ schema: resultSchema, input: { version: required.version, operation: 'explain', topic, capabilities, facts, ...(route ? { route } : {}) } });
}

/** Financial metadata without its safety binding remains unavailable; reasons are never echoed. */
function bindingStatus({ tool }: { tool: OmToolDefinition }): 'connected' | 'unavailable' {
    if (tool.unavailableReason || tool.policy === 'internal') return 'unavailable';
    if ((tool.policy === 'generation' || tool.policy === 'spend') && (!tool.safety || !tool.prepareEffect)) return 'unavailable';
    return 'connected';
}

/** Fresh operation IDs avoid replaying stale read results. Dispatch retains scoped policy,
 * cancellation, observation and the existing 64-KiB result bound; no vendor probes or writes.
 */
async function readFact(required: Omit<GuideRequest, 'definitions'> & { tool: string; definitions: readonly OmToolDefinition[] }, options: { signal?: AbortSignal }): Promise<Fact> {
    const unavailable: Fact = { tool: required.tool, status: 'unavailable' };
    const definition = required.definitions.find(tool => tool.name === required.tool);
    if (!definition || definition.policy !== 'read' || definition.effects.length === 0 || definition.effects.some(effect => effect !== 'read') || definition.unavailableReason) return unavailable;
    const input: Record<string, number> = ['addons_list', 'integrations_list', 'om_media_list'].includes(required.tool) ? { limit: 5 } : {};
    const result = await required.tools.dispatch({ context: required.context,
        call: { name: required.tool, input, operationId: required.ids.next({}) }, signal: options.signal });
    if (!result.ok || result.value.status !== 'completed') return unavailable;
    const projected = projectFact({ tool: required.tool, value: result.value.output, context: required.context });
    if (!projected) return unavailable;
    const fact = factSchema.safeParse({ tool: required.tool, status: 'available', ...projected });
    return fact.success ? fact.data : unavailable;
}

/** Validate selected public DTOs and return only fixed projections, never raw service objects.
 * Inventories expose one page of at most five summaries; a cursor/extra rows means truncated.
 */
function projectFact(required: { tool: string; value: unknown; context: CallContext }): { data: unknown; truncated: boolean } | null {
    switch (required.tool) {
        case localAccessGetTool: {
            const setting = localAccessStatusSchema.safeParse(required.value);
            return setting.success ? { data: setting.data, truncated: false } : null;
        }
        case 'om_workspace_current': {
            const scope = scopeSchema.strip().safeParse(required.value);
            if (!scope.success || scope.data.ownerId !== required.context.scope.ownerId || scope.data.workspaceId !== required.context.scope.workspaceId) return null;
            return { data: { workspaceId: scope.data.workspaceId }, truncated: false };
        }
        case 'om_allowance_get': {
            const allowance = generationAllowanceSettingsSchema.safeParse(required.value);
            return allowance.success ? { data: allowance.data, truncated: false } : null;
        }
        case 'integrations_list': return projectIntegrations(required);
        case 'addons_list': return projectAddons(required);
        case 'om_chart_providers_list': return projectCharts(required);
        case 'om_media_list': return projectMedia(required);
        default: return null;
    }
}

/** Saved status is not verification; connection identifiers are unnecessary for help. */
function projectIntegrations(required: { value: unknown }): { data: unknown; truncated: boolean } | null {
    const page = integrationListSchema.safeParse(required.value);
    if (!page.success) return null;
    return { data: page.data.items.slice(0, 5).map(({ pluginId, status }) => ({ pluginId, status })), truncated: page.data.cursor !== null || page.data.items.length > 5 };
}
/** Show lifecycle state without descriptions, instructions or revision metadata. */
function projectAddons(required: { value: unknown }): { data: unknown; truncated: boolean } | null {
    const page = addonListSchema.safeParse(required.value);
    if (!page.success) return null;
    return { data: page.data.items.slice(0, 5).map(({ id, kind, enabled }) => ({ id, kind, enabled })), truncated: page.data.cursor !== null || page.data.items.length > 5 };
}
/** Chart asset URLs/digests stay out of help; inventory is not admission evidence. */
function projectCharts(required: { value: unknown }): { data: unknown; truncated: boolean } | null {
    const page = chartProviderListSchema.safeParse(required.value);
    if (!page.success) return null;
    return { data: page.data.providers.slice(0, 5).map(({ id, pluginId, kinds }) => ({ id, pluginId, kinds })), truncated: page.data.providers.length > 5 };
}

/** Media titles, provenance and blob storage addresses are unnecessary for help. */
function projectMedia(required: { value: unknown; context: CallContext }): { data: unknown; truncated: boolean } | null {
    const page = z.object({ items: z.array(z.object({ record: z.object({ id: idSchema, workspaceId: idSchema }) })).max(5), cursor: idSchema.nullable() }).safeParse(required.value);
    if (!page.success || page.data.items.some(asset => asset.record.workspaceId !== required.context.scope.workspaceId)) return null;
    return { data: page.data.items.map(asset => ({ assetId: asset.record.id })), truncated: page.data.cursor !== null };
}
