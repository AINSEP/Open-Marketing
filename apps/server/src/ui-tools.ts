/** Jini component/page tools; transport is injected by server composition, policy by om-tools. */
import { z } from 'zod';
import { NAVIGATION_CAPABILITIES, PAGE_CAPABILITIES } from '@jini-ai/agentic';
import { findCapabilityInputError } from '@jini-ai/core/contracts/capabilities';
import { A2UI_DISPLAY_ONLY_PROPERTY, createA2uiInterpreter, createLabCatalog, flattenRenderTree } from '@jini-ai/protocol/a2ui';
import type { Catalog, ComponentInstance } from '@jini-ai/protocol/a2ui';
import { describeComponentTool, searchComponentsTool } from '@jini-ai/mcp';
import { toJsonSchemaCompat } from '@modelcontextprotocol/sdk/server/zod-json-schema-compat.js';
import { boundedJsonSchema, chatDisplayActionHandle, chatDisplaySchema, chatWatchPreferenceHandle, epochSchema, idSchema, moneySchema, parseBoundary, studioPageToolIds, surfaceAcknowledgementSchema, toolDescriptorSchema, watchPreferenceSchema } from '@open-marketing/contracts';
import type { CallContext, ClockPort, IdPort, Outcome, SurfaceAcknowledgement } from '@open-marketing/contracts';
import type { OmToolDefinition } from './om-tool-types.js';
import { localFailure } from './composition/local-auth.js';
import { assistantUiManifests, chartReadbackSchema, chartRender, chartSurfaceInputSchema, type ChartSurfaceInput } from './chart-surfaces.js';

/** Host binds the current run to exactly one authenticated frontend; headless calls fail closed.
 * Implementations retain the run deadline/signal, recheck authority before delivery, and validate
 * response identity. They must never turn missing acknowledgements into rendered/completed.
 */
export interface UiFrontendPort {
    chartSurface?(required: { context: CallContext; input: ChartSurfaceInput; signal?: AbortSignal }): Promise<Outcome<unknown>>;
    acknowledge(required: { context: CallContext; result: SurfaceAcknowledgement }): Promise<Outcome<void>>;
    page(required: { context: CallContext; name: string; input: unknown; signal?: AbortSignal }): Promise<Outcome<unknown>>;
    render(required: { context: CallContext; surfaceId: string; messages: readonly unknown[]; signal?: AbortSignal }): Promise<Outcome<SurfaceAcknowledgement>>;
}
const searchSchema = z.strictObject({ query: z.string().min(1).max(1024).describe('Component name or capability to look up.'), limit: z.number().int().min(1).max(25).default(10).describe('Maximum number of matching component summaries.') });
const describeSchema = z.strictObject({ id: idSchema.describe('Exact component ID returned by component search.') });
const renderSchema = z.strictObject({ components: z.array(boundedJsonSchema).min(1).max(100).describe('Complete flat component tree with a root and ID references.'), target: idSchema.optional().describe('Live chart surface ID to replace in place.') });
const allowanceHandoff = 'allowance-owner-handoff';
const allowanceProposalSchema = z.strictObject({ minorUnits: moneySchema.shape.minorUnits, revision: epochSchema });
const tabExample = 'Use navigation.open({page:"activity",tab:"leads"}) for a tab.';
const entityExample = 'For an entity, use page.navigate({page:"media-library",entity:{type:"media",id:"<asset-id>"}}) or navigation.open({page:"media-library",tab:"library",item:"<asset-id>"}).';
const selectionAdvice = 'If selection is unconfirmed, check page.context and offer to open the item from the visible list if it is not already open.';
const descriptions: Readonly<Record<string, string>> = {
    'page.navigate': 'Do not pass query.tab. ' + tabExample + ' ' + entityExample + ' ' + selectionAdvice,
    'navigation.open': 'Open a tab with {page:"activity",tab:"leads"}. ' + entityExample + ' ' + selectionAdvice,
    'page.fill': `In an open Studio chat, handle ${chatDisplayActionHandle} saves device-local display preferences. Pass text as JSON with tools (${chatDisplaySchema.shape.tools.options.join(', ')}), done (boolean) and thinking (boolean). For “Let me watch you work” or “Work in the background”, use ${chatWatchPreferenceHandle} with text ${watchPreferenceSchema.options.join(', ')}. The returned field confirms the saved preference for subsequent turns. For an owner-only generation allowance change, first read om_allowance_get and open Settings → Allowance with navigation.open. Then use ${allowanceHandoff} with text '{"minorUnits":400,"revision":0}', replacing the example amount and revision with the requested USD cents and the read revision. This opens a proposal only. Ask the owner to select Save limit, and read om_allowance_get after they confirm. Offer a separate owner proposal to undo, using the verified new revision. Never fill or click the owner Save control yourself.`,
};
const renderUiToolName = 'assistant_render_ui';
const chartSurfaceToolName = 'assistant_chart_surface';
const studioCapabilities = [...PAGE_CAPABILITIES, ...NAVIGATION_CAPABILITIES].filter(({ id }) => studioPageToolIds.includes(id));
const localReadEffects = ['page.highlight', 'page.scroll_to', 'page.scroll', 'page.go_back'];
export const assistantUiToolNames = [searchComponentsTool.name, describeComponentTool.name, renderUiToolName, chartSurfaceToolName];

/** The built-in drawing tools never require plugin or vendor discovery. */
export function targetsAssistantUi({ name, names }: { name?: string; names?: readonly string[] }): boolean {
    return name ? assistantUiToolNames.includes(name) : names?.every(item => assistantUiToolNames.includes(item)) === true;
}

/** Headless catalog shares the published wire/props schemas with A2uiSurfaceCard, no React import.
 * @complexity O(c), fixed published catalog size; no global registry is created or modified.
 */
export function createUiCatalog(required: Record<string, never>): Catalog {
    const base = createLabCatalog(required);
    const components = new Map(base.components);
    for (const manifest of assistantUiManifests) components.set(manifest.id, { kind: 'container', propsSchema: manifest.propsSchema });
    return { ...base, components };
}

/** Validate wire, props and expanded tree before sending anything to a browser.
 * @returns Bounded plain JSON messages or invalid_input; there are no browser effects here.
 * @complexity O(expanded nodes), Jini ceiling 50,000; accepted tree <=100 nodes/depth 16.
 */
export function prepareUiSurface(required: { input: unknown; surfaceId: string; clock: ClockPort; ids: IdPort }): Outcome<readonly unknown[]> {
    const parsed = checkedRenderInput({ input: required.input });
    if (!parsed.ok) return parsed;
    const catalog = createUiCatalog({});
    const messages = [
        { version: 'v1.0', createSurface: { surfaceId: required.surfaceId, catalogId: catalog.catalogId, dataModel: {},
            // One-shot rendering waits for a browser receipt. Questions use a separate exchange.
            surfaceProperties: { [A2UI_DISPLAY_ONLY_PROPERTY]: true } } },
        { version: 'v1.0', updateComponents: { surfaceId: required.surfaceId, components: parsed.value.components } },
    ];
    if (!boundedJsonSchema.safeParse(messages).success) return localFailure({ code: 'limit_exceeded', message: 'Surface exceeds 64 KiB/depth 16' });
    const interpreter = createA2uiInterpreter({ catalog, clock: { nowMs: () => required.clock.now({}) }, ids: required.ids });
    for (const raw of messages) {
        const applied = interpreter.applyAgentMessage({ raw });
        if (applied.unattributedViolation || applied.rendererMessages.some(message => 'error' in message))
            return localFailure({ code: 'invalid_input', message: 'Jini rejected the surface wire, component or props' });
    }
    return checkedSurfaceTree({ interpreter, surfaceId: required.surfaceId, componentCount: parsed.value.components.length, messages });
}

/** Reject missing/cyclic references and expansion beyond the declared rendering bounds. */
function checkedSurfaceTree(required: { interpreter: ReturnType<typeof createA2uiInterpreter>; surfaceId: string; componentCount: number; messages: readonly unknown[] }): Outcome<readonly unknown[]> {
    const { interpreter } = required;
    const surface = interpreter.getSurface({ surfaceId: required.surfaceId });
    if (!surface || !interpreter.getRoot({ surfaceId: required.surfaceId })) return localFailure({ code: 'invalid_input', message: 'Surface must contain a root component' });
    if (surface.components.size !== required.componentCount) return localFailure({ code: 'invalid_input', message: 'Duplicate component IDs are not allowed' });
    const nodes = flattenRenderTree({ components: surface.components, rootId: 'root', getChildIds: componentChildren });
    if (nodes.length > 100 || nodes.some(node => node.depth > 16 || node.status !== 'ok'))
        return localFailure({ code: 'invalid_input', message: 'Surface has missing/cyclic children or exceeds 100 rendered nodes/depth 16' });
    return { ok: true, value: required.messages };
}
function componentChildren(required: { component: ComponentInstance }): readonly string[] {
    const { children, child } = required.component.props;
    if (Array.isArray(children)) return children.filter((value): value is string => typeof value === 'string');
    return typeof child === 'string' ? [child] : [];
}

/** Display-envelope boundary shared by owner acknowledgement routes and render tool adapters. */
export function checkedSurfaceAcknowledgement(required: { input: unknown; surfaceId: string; runId: string }): Outcome<SurfaceAcknowledgement> {
    const parsed = parseBoundary({ schema: surfaceAcknowledgementSchema, input: required.input });
    if (!parsed.ok) return parsed;
    if (parsed.value.surfaceId !== required.surfaceId || parsed.value.runId !== required.runId)
        return localFailure({ code: 'protocol_mismatch', message: 'Different surface/run acknowledged' });
    return parsed;
}

/** Plain definitions go through the existing generic OM dispatcher, including local page writes.
 * Missing frontend transport advertises NEEDS; it never fabricates browser completion.
 * @example buildUiToolDefinitions({ runtime: { clock, ids }, frontend });
 * @complexity Fixed catalog/page count; searches <=25 results and inputs <=64 KiB.
 */
export function buildUiToolDefinitions(required: { runtime: { clock: ClockPort; ids: IdPort } | null; frontend?: UiFrontendPort }): readonly OmToolDefinition[] {
    const catalog = createUiCatalog({});
    const definition = (input: { name: string; description: string; schema: z.ZodType; policy: 'read' | 'write'; invoke: OmToolDefinition['invoke']; frontend?: true; parse?: OmToolDefinition['parse'] }): OmToolDefinition => ({
        name: input.name, capability: input.description, description: input.description, revision: 'a5-1', effects: [input.policy], policy: input.policy, sideEffects: input.policy === 'write' ? 'local' : 'none',
        inputSchema: toolDescriptorSchema.shape.inputSchema.parse(z.toJSONSchema(input.schema, { io: 'input' })),
        unavailableReason: input.frontend && (!required.frontend || !required.runtime) ? 'NEEDS A5 composition: no authenticated frontend-session transport' : undefined,
        parse: input.parse ?? (value => parseBoundary({ schema: input.schema, input: value.input })), invoke: input.invoke,
    });
    return [
        definition({ name: searchComponentsTool.name, description: `Find components for cards, charts, tables and other chat displays.
Use when: You need to choose a supported component before assembling a Studio display.
Don't use when: You have the exact component ID and need its properties — use describe_component instead.
Arguments: Search by a short component name or capability, such as chart or column.
Returns: A list of matching component summaries. Use id to open the component's property schema.
Side effects: None; read-only.
Fails when: The search text or result limit fails command input validation (invalid_input).`, schema: searchSchema, policy: 'read',
            invoke: async input => {
                const query = searchSchema.parse(input.input);
                return { ok: true, value: [...catalog.components.keys()].map(id => componentSummary({ id }))
                    .filter(item => JSON.stringify(item).toLowerCase().includes(query.query.toLowerCase())).slice(0, query.limit) };
            } }),
        definition({ name: describeComponentTool.name, description: `Read the property schema for one chat display component.
Use when: You need the exact properties for a component you found in Studio.
Don't use when: You need to discover components by purpose — use search_components instead.
Arguments: Use the exact id from search_components.
Returns: The component summary and propsSchema. Use propsSchema to build an instance for rendering.
Side effects: None; read-only.
Fails when: The component ID is unknown or its description cannot be represented within the result schema (invalid_input).`, schema: describeSchema, policy: 'read',
            invoke: async input => {
                const { id } = describeSchema.parse(input.input);
                const component = catalog.components.get(id);
                if (!component) return localFailure({ code: 'invalid_input', message: 'Component is not in the Jini catalog' });
                // SDK handles Jini's Zod 3 schema. The opaque cast avoids recursive comparison of
                // independent Zod installs; only converted plain JSON crosses into OM's Zod 4.
                const propsSchema = toJsonSchemaCompat(component.propsSchema as unknown as Parameters<typeof toJsonSchemaCompat>[0]);
                return parseBoundary({ schema: boundedJsonSchema, input: { ...componentSummary({ id }), propsSchema } });
            } }),
        definition({ name: renderUiToolName, description: `Show a new card, chart or table in the current Studio conversation.
Use when: You have the data or text options and want to present them as a structured display. For side-by-side text alternatives, use a Row of shadcn.card children with the full text in content.
Don't use when: You are removing a note or undoing an edit to a live chart — use assistant_chart_surface instead.
Arguments: Send a flat component array with one root ID and children referenced by ID. Look up props with describe_component. Omit target to add one card, or use the live chart's surfaceId as target with a full replacement.
Returns: A frontend acknowledgement with surfaceId. For charts, check charts in display order and their renderer values, including table fallback, before describing what appeared. A targeted replacement includes the new revision.
Side effects: Adds a display card or updates the targeted chart in place. It leaves source records as stored.
Fails when: The run has no live frontend (unavailable), the component tree is invalid (invalid_input), it exceeds display limits (limit_exceeded), or the wrong run or surface acknowledges it (protocol_mismatch).`, schema: renderSchema, policy: 'write', frontend: true, parse: checkedRenderInput,
            invoke: async input => {
                if (!required.frontend || !required.runtime || !input.context.runId) return localFailure({ code: 'unavailable', message: 'No live frontend is bound to this run' });
                const parsed = checkedRenderInput({ input: input.input });
                if (!parsed.ok) return parsed;
                const surfaceId = required.runtime.ids.next({});
                const messages = prepareUiSurface({ ...required.runtime, input: parsed.value, surfaceId });
                if (!messages.ok) return messages;
                const { target, components } = parsed.value;
                if (target) return replaceTargetChart({ frontend: required.frontend, context: input.context }, { target, components });
                const result = await required.frontend.render({ ...input, surfaceId, messages: messages.value });
                if (!result.ok) return result;
                return checkedSurfaceAcknowledgement({ input: result.value, surfaceId, runId: input.context.runId ?? '' });
            } }),
        definition({ name: chartSurfaceToolName, description: `Inspect a live chart, remove a note, replace its display or undo the last chart edit.
Use when: The user asks for a change to a chart already shown in this conversation or you need its latest acknowledged details.
Don't use when: You want a new chart or text card — use assistant_render_ui instead.
Arguments: Read with no surfaceId for the latest chart or supply the ID for a specific one. For edits, use the surfaceId and revision from read. For remove_note, use the requested standalone note's componentId. For replace, send the full flat component array. Use undo when canUndo is true.
Returns: Read returns placement, revision, charts, text and canUndo. Edits return the replacement acknowledgement. Verify placement, revision and renderer before reporting success.
Side effects: An edit replaces the display on the same live card. Reading leaves it alone and edits do not change source datasets.
Fails when: A chart or undo is unavailable (unavailable), the revision has changed (conflict), or the selected note cannot be removed (invalid_input).`, schema: chartSurfaceInputSchema, policy: 'write', frontend: true,
            invoke: async input => required.frontend?.chartSurface?.({ ...input, input: chartSurfaceInputSchema.parse(input.input) })
                ?? localFailure({ code: 'unavailable', message: 'No live chart transport is bound to this run' }) }),
        ...studioCapabilities.map((capability): OmToolDefinition => ({ name: capability.id, capability: capability.description,
            description: [capability.description, descriptions[capability.id]].filter(Boolean).join(' '),
            revision: 'a5-1', effects: [capability.risk], policy: capability.risk, sideEffects: capability.risk === 'write' || localReadEffects.includes(capability.id) ? 'local' : 'none',
            inputSchema: toolDescriptorSchema.shape.inputSchema.parse(capability.inputSchema),
            unavailableReason: !required.frontend ? 'NEEDS A5 composition: no authenticated frontend-session transport' : undefined,
            parse: (input: { input: unknown }) => checkedPageInput({ capability, input: input.input }),
            invoke: async (input: Parameters<OmToolDefinition['invoke']>[0]) => required.frontend
                ? required.frontend.page({ ...input, name: capability.id }) : localFailure({ code: 'unavailable', message: 'No live frontend is bound to this run' }),
        })),
    ];
}
function checkedRenderInput({ input }: { input: unknown }): Outcome<z.infer<typeof renderSchema>> {
    const parsed = parseBoundary({ schema: renderSchema, input });
    if (!parsed.ok) return parsed;
    const nested = parsed.value.components.findIndex(component => component !== null && typeof component === 'object' && Object.hasOwn(component, 'props'));
    return nested === -1 ? parsed : localFailure({ code: 'invalid_input',
        message: `Invalid components[${nested}].props. Put fields such as text or series directly beside id and component. For example, {"id":"root","component":"Text","text":"Note"}.` });
}

/** A render with a target updates that live chart card in place at its next revision; the
 * model names the card, so side-by-side charts stay separate. An unknown target fails closed.
 */
async function replaceTargetChart(required: { frontend: UiFrontendPort; context: CallContext }, render: { target: string; components: readonly unknown[] }): Promise<Outcome<unknown>> {
    const chartSurface = required.frontend.chartSurface;
    const components = chartRender({ components: render.components });
    if (!chartSurface) return localFailure({ code: 'unavailable', message: 'No live chart transport is bound to this run' });
    if (!components) return localFailure({ code: 'invalid_input', message: 'A target replaces a chart card, so components must include a chart. Omit target to add a new card.' });
    const current = await chartSurface({ context: required.context, input: { action: 'read', surfaceId: render.target } });
    const readback = current.ok ? chartReadbackSchema.safeParse(current.value) : undefined;
    if (!readback?.success) return localFailure({ code: 'unavailable',
        message: `Target ${render.target} is not a settled chart card in this chat. Read assistant_chart_surface for the live surfaceId, or omit target to add a new card.` });
    // The replacement receipt is the relayed browser acknowledgement plus the chart revision.
    return chartSurface({ context: required.context, input: { action: 'replace', surfaceId: render.target, revision: readback.data.revision, components } });
}

function isAllowanceProposal({ text }: { text: unknown }): boolean {
    if (typeof text !== 'string' || text.length > 120) return false;
    try { return allowanceProposalSchema.safeParse(JSON.parse(text)).success; } catch { return false; }
}

function componentSummary(required: { id: string }) {
    const manifest = assistantUiManifests.find(item => item.id === required.id);
    return { id: required.id, provider: manifest?.provider ?? 'a2ui.basic', capabilities: manifest?.capabilities ?? [required.id.toLowerCase()], description: manifest?.description ?? required.id };
}
function rejectRouteQuery({ input }: { input: unknown }): Outcome<never> {
    const field = input !== null && typeof input === 'object' && Object.hasOwn(input, 'tab') ? 'query.tab' : 'query';
    return localFailure({ code: 'invalid_input', message: 'Invalid ' + field + '. ' + tabExample + ' ' + entityExample });
}

function checkedPageInput(required: { capability: (typeof studioCapabilities)[number]; input: unknown }): Outcome<unknown> {
    const parsed = parseBoundary({ schema: z.record(z.string(), boundedJsonSchema), input: required.input });
    if (!parsed.ok) return parsed;
    if (required.capability.id === 'page.navigate' && parsed.value.query !== undefined)
        return rejectRouteQuery({ input: parsed.value.query });
    const error = findCapabilityInputError({ capability: required.capability, input: parsed.value });
    if (error) return localFailure({ code: 'invalid_input', message: error });
    if (required.capability.id === 'page.fill' && parsed.value.handle === chatWatchPreferenceHandle && !watchPreferenceSchema.safeParse(parsed.value.text).success)
        return localFailure({ code: 'invalid_input', message: 'Invalid assistant work mode' });
    if (required.capability.id === 'page.fill' && parsed.value.handle === allowanceHandoff && !isAllowanceProposal({ text: parsed.value.text }))
        return localFailure({ code: 'invalid_input', message: 'Invalid allowance proposal. Pass only minorUnits (USD cents) and the observed revision as JSON text.' });
    return parsed;
}
