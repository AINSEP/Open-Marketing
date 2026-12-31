/** Jini component/page tools; transport is injected by server composition, policy by om-tools. */
import { z } from 'zod';
import { NAVIGATION_CAPABILITIES, PAGE_CAPABILITIES } from '@jini-ai/agentic';
import { findCapabilityInputError } from '@jini-ai/core/contracts/capabilities';
import { A2UI_DISPLAY_ONLY_PROPERTY, createA2uiInterpreter, createLabCatalog, flattenRenderTree } from '@jini-ai/protocol/a2ui';
import type { ApplyMessageResult, Catalog, ComponentInstance } from '@jini-ai/protocol/a2ui';
import { describeComponentTool, searchComponentsTool } from '@jini-ai/mcp';
import { chartKindProblem } from '@jini-ai/core/contracts/charts';
import { CHART_SPEC_COMPONENT_ID, chartSpecSchema } from '@jini-ai/ui/charts';
import { toJsonSchemaCompat } from '@modelcontextprotocol/sdk/server/zod-json-schema-compat.js';
import { boundedJsonSchema, chatDisplayActionHandle, chatDisplaySchema, chatWatchPreferenceHandle, epochSchema, idSchema, mediaContentUrlPattern, moneySchema, parseBoundary, studioPageToolIds, studioToolFailureText, themePackActionSchema, themePackCapability, surfaceAcknowledgementSchema, toolDescriptorSchema, watchPreferenceSchema } from '@open-marketing/contracts';
import type { CallContext, ClockPort, IdPort, Outcome, SurfaceAcknowledgement } from '@open-marketing/contracts';
import type { OmToolDefinition } from './om-tool-types.js';
import { serviceDefinition } from './om-tools/service-definition.js';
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
const searchSchema = z.strictObject({ query: z.string().min(1).max(1024).describe('Short text matching a component identifier or description.'), limit: z.number().int().min(1).max(25).default(10).describe('Maximum matching components, defaulting to 10.') });
const describeSchema = z.strictObject({ id: idSchema.describe('Component ID returned by search_components.') });
const renderSchema = z.strictObject({ components: z.array(boundedJsonSchema).min(1).max(100).describe('Flat list of components with IDs, component types and props beside each ID.'), target: idSchema.optional().describe('Surface ID of an existing live chart to replace. Omit to add a new display.') });
const allowanceHandoff = 'allowance-owner-handoff';
const allowanceProposalSchema = z.strictObject({ minorUnits: moneySchema.shape.minorUnits, revision: epochSchema });
const tabExample = 'Use navigation.open({page:"activity",tab:"leads"}) for a tab.';
const entityExample = 'For an entity, use page.navigate({page:"media-library",entity:{type:"media",id:"<asset-id>"}}) or navigation.open({page:"media-library",tab:"library",item:"<asset-id>"}). The Slides, Docs, Spreadsheets and PDF pages each open a saved file by its ID, for example navigation.open({page:"slides",item:"<deck-id>"}).';
const presentationExample = 'Use when: the person asks to see a saved presentation, document, spreadsheet or PDF on screen, or to start a presentation or slideshow. To start presenting use navigation.open({page:"slides",item:"<deck-id>",tab:"present"}). Fails when: no file has that ID, the presentation has no slides, or a PDF is open for signing.';
const selectionAdvice = 'If selection is unconfirmed, check page.context and offer to open the item from the visible list if it is not already open.';
/** What people ask when they want a screen or saved file in front of them. */
const searches: Readonly<Record<string, OmToolDefinition['search']>> = {
    'navigation.open': {
        keywords: ['open on screen', 'start presentation', 'slideshow', 'show my deck', 'open page', 'navigate workspace', 'go to screen', 'view section', 'switch tab'],
        queries: ['Start the slideshow for my launch deck.', 'Put that document up on my screen.', 'Take me to another page in my workspace.'],
    },
};
const descriptions: Readonly<Record<string, string>> = {
    'page.click': 'Use a handle from page.find_elements. Only supported local controls can be clicked. A published handle may be readable without being clickable. The dashboard account setup links can open the setup page. Signing in, connecting an account and answering approvals are user actions. Use the tool catalog for business actions.',
    'page.scroll_to': `
Use when: A published Studio control is offscreen and you want it brought into view.
Don't use when: You only want to move the viewport without targeting a control — use page.scroll instead.
Arguments: Use the published handle from page.find_elements.
Returns: scrolledTo identifies the target handle the driver brought into view.
Side effects: Moves the viewport. The target control is left untouched.
Fails when: The scroll request has invalid fields (invalid_input) or the live frontend is missing (unavailable).`,
    'page.go_back': `
Use when: You want to return to the previous entry in Studio's own history.
Don't use when: You want to open a particular page or tab — use navigation.open instead.
Arguments: The frontend checks the previous entry in app history.
Returns: wentBack is true after the driver completes. Use page.context to check the new view.
Side effects: Changes the route of the live frontend. It does not edit the records on either page.
Fails when: The run has no active frontend for history navigation (unavailable), or the empty input has unexpected fields (invalid_input).`,
    'page.navigate': 'Do not pass query.tab. ' + tabExample + ' ' + entityExample + ' ' + selectionAdvice,
    'navigation.open': 'Open a tab with {page:"activity",tab:"leads"}. ' + entityExample + ' ' + presentationExample + ' ' + selectionAdvice,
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
    const problem = parsed.value.components.map(component => neutralChartProblem({ component })).find(reason => reason !== undefined);
    if (problem !== undefined) return localFailure({ code: 'invalid_input',
        message: studioToolFailureText.chartProblemPrefix + problem + '.' });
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
        const rejection = surfaceRejection({ applied });
        if (rejection !== undefined)
            return localFailure({ code: 'invalid_input', message: ('Jini rejected the surface wire, component or props: ' + rejection).slice(0, 400) });
    }
    return checkedSurfaceTree({ interpreter, surfaceId: required.surfaceId, componentCount: parsed.value.components.length, messages });
}

/** What was wrong, so the assistant can correct the call instead of guessing. */
function surfaceRejection({ applied }: { applied: ApplyMessageResult }): string | undefined {
    if (applied.unattributedViolation) return applied.unattributedViolation;
    for (const message of applied.rendererMessages) if ('error' in message) return message.error.message;
}

const neutralChart = z.object({ component: z.literal(CHART_SPEC_COMPONENT_ID), spec: z.unknown() });

function neutralChartProblem({ component }: { component: unknown }): string | undefined {
    const chart = neutralChart.safeParse(component).data;
    if (!chart) return;
    const spec = chartSpecSchema.safeParse(chart.spec).data;
    return spec && chartKindProblem({ spec });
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
    const definition = (input: { name: string; description: string; schema: z.ZodType; policy: 'read' | 'write'; invoke: OmToolDefinition['invoke']; frontend?: true; parse?: OmToolDefinition['parse']; search?: OmToolDefinition['search'] }): OmToolDefinition => ({
        name: input.name, capability: input.description, description: input.description, revision: 'a5-1', effects: [input.policy], policy: input.policy, sideEffects: input.policy === 'write' ? 'local' : 'none',
        inputSchema: toolDescriptorSchema.shape.inputSchema.parse(z.toJSONSchema(input.schema, { io: 'input' })),
        unavailableReason: input.frontend && (!required.frontend || !required.runtime) ? 'NEEDS A5 composition: no authenticated frontend-session transport' : undefined,
        parse: input.parse ?? (value => parseBoundary({ schema: input.schema, input: value.input })), invoke: input.invoke, search: input.search,
    });
    return [
        definition({ name: searchComponentsTool.name, description: `Find available Studio display components for charts, tables and other layouts.
Use when: You know what kind of layout you want and need its registered component ID.
Don't use when: You already know the component ID and need its exact props — use describe_component instead.
Arguments: Try a short query matching a component ID or capability, such as chart, table or column.
Returns: A matching component list with id, provider, capabilities and description. Pass id to describe_component.
Side effects: None; read-only.
Fails when: The component query or result limit fails validation (invalid_input).`, schema: searchSchema, policy: 'read',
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
        definition({ name: renderUiToolName, description: `Render a chart, table or other data display in the live Studio conversation.
Use when: You want to make a chart from retrieved spreadsheet rows, display a data table, or show text options side by side. Use every source row in the chart or its aggregation. A repeated date and channel alone does not make a row a duplicate. If any row is left out, identify each excluded row, explain why, and state the effect on totals.
Don't use when: You want to remove a chart note or undo an edit — use assistant_chart_surface instead.
Arguments: Use search_components and describe_component for props. Use chart.spec with kind funnel, heatmap or combo and the corresponding data shape from describe_component. Pass flat components with exactly one component whose ID is root, and reference children by ID. To show text options side by side, use a Row with a shadcn.card for each option. For an Image use the displayUrl returned by media_import_file. Pass the current surfaceId as target to replace a chart.
Returns: An acknowledgement with placement and charts in display order. Check each renderer for a provider ID. A table fallback means the chart did not render. If status is sent, the rendering outcome is still pending. Read assistant_chart_surface with that surfaceId before reporting whether it drew.
Side effects: Adds a display card when target is omitted or replaces the specified chart in place. It does not save the result to Reports.
Fails when: The view has no bound frontend (unavailable), components are invalid (invalid_input), or the surface exceeds the response bounds (limit_exceeded).`, schema: renderSchema, policy: 'write', frontend: true, parse: checkedRenderInput,
            search: { keywords: ['chart', 'visualize spreadsheet data', 'plot rows'], queries: ['Make a chart from this spreadsheet.', 'Plot monthly signups using these cells.'] },
            invoke: async input => {
                if (!required.frontend || !required.runtime || !input.context.runId) return localFailure({ code: 'unavailable', message: 'No live frontend is bound to this run' });
                const parsed = checkedRenderInput({ input: input.input });
                if (!parsed.ok) return parsed;
                const surfaceId = required.runtime.ids.next({});
                const messages = prepareUiSurface({ ...required.runtime, input: parsed.value, surfaceId });
                if (!messages.ok) return messages;
                const { target, components } = parsed.value;
                if (target) return confirmChartRender({ result: await replaceTargetChart({ frontend: required.frontend, context: input.context }, { target, components }), components });
                const result = await required.frontend.render({ ...input, surfaceId, messages: messages.value });
                if (!result.ok) return result;
                return confirmChartRender({ result: checkedSurfaceAcknowledgement({ input: result.value, surfaceId, runId: input.context.runId }), components });
            } }),
        definition({ name: chartSurfaceToolName, description: `Read or edit a live chart card in the current conversation.
Use when: You want to see a chart's placement, replace it, remove a standalone note or undo its last edit.
Don't use when: You want to add a new chart card — use assistant_render_ui instead.
Arguments: Read the chart first for surfaceId and revision. Use the note's componentId to remove it, or pass complete flat components to replace it. Only undo when canUndo is true.
Returns: A chart snapshot or edit acknowledgement. Check surfaceId, placement, charts and revision to confirm the result.
Side effects: Edits the live card when requested, keeping its placement. It does not change a saved report.
Fails when: The live chart is unavailable (unavailable), a revision changed (conflict), or the note or replacement is invalid (invalid_input).`, schema: chartSurfaceInputSchema, policy: 'write', frontend: true,
            search: { keywords: ['edit chart card', 'undo chart edit'], queries: ['Undo my last change to that chart.', 'Remove the note from the chart card.'] },
            invoke: async input => required.frontend?.chartSurface?.({ ...input, input: chartSurfaceInputSchema.parse(input.input) })
                ?? localFailure({ code: 'unavailable', message: 'No live chart transport is bound to this run' }) }),
        appearanceThemePackTool(required),
        ...studioCapabilities.map((capability): OmToolDefinition => ({ name: capability.id, capability: capability.description,
            description: [capability.description, descriptions[capability.id]].filter(Boolean).join(' '),
            revision: 'a5-1', search: searches[capability.id], effects: [capability.risk], policy: capability.risk, sideEffects: capability.risk === 'write' || localReadEffects.includes(capability.id) ? 'local' : 'none',
            inputSchema: toolDescriptorSchema.shape.inputSchema.parse(capability.inputSchema),
            unavailableReason: !required.frontend ? 'NEEDS A5 composition: no authenticated frontend-session transport' : undefined,
            parse: (input: { input: unknown }) => checkedPageInput({ capability, input: input.input }),
            invoke: async (input: Parameters<OmToolDefinition['invoke']>[0]) => required.frontend
                ? required.frontend.page({ ...input, name: capability.id }) : localFailure({ code: 'unavailable', message: 'No live frontend is bound to this run' }),
        })),
    ];
}
function appearanceThemePackTool({ frontend }: { frontend?: UiFrontendPort }): OmToolDefinition {
    return { ...serviceDefinition({
        name: themePackCapability, schema: themePackActionSchema, policy: 'write', sideEffects: 'local',
        capability: `Install a JSON theme pack or remove an installed pack from this device.
Use when: The user wants to add a theme pack to Studio's Appearance picker or remove a pack that is already installed.
Don't use when: The user wants to find an installed pack or its control — use page.find_elements in Appearance instead.
Arguments: For installation, pass the complete theme JSON as file text. For removal, find its ID from the appearance-pack- handles in Appearance. Removal requires owner approval.
Returns: An object with status set to installed or removed, and the pack id.
Side effects: Changes theme packs stored on this device. Removing the active pack clears its selection. Installing a pack adds it to the picker without selecting it.
Fails when: The input is invalid (invalid_input) or no authenticated Studio frontend is available (unavailable)`,
        async invoke({ context, value, signal }) {
            return frontend?.page({ context, signal, name: themePackCapability, input: value })
                ?? localFailure({ code: 'unavailable', message: 'Open Studio to manage theme packs.' });
        },
    }), search: { keywords: ['theme pack', 'install a theme'], queries: ['Install this theme pack file.', 'Remove a theme pack I added to Studio.'] },
        requiresExactApproval: ({ input }) => themePackActionSchema.safeParse(input).data?.action === 'remove',
        // Removing a pack is a delete, so its card is a delete card.
        argumentPolicy: ({ input }) => themePackActionSchema.safeParse(input).data?.action === 'remove' ? 'destructive' : 'write',
        unavailableReason: frontend ? undefined : 'No authenticated Studio frontend is available' };
}
const previewSource = z.object({ component: z.literal('Image'), url: z.string() });
/** The chat card draws "Image unavailable" for every other address, so the model must hear it first. */
function unshowablePreviewSource({ component }: { component: unknown }): boolean {
    const url = previewSource.safeParse(component).data?.url;
    return url !== undefined && !mediaContentUrlPattern.test(url);
}

function checkedRenderInput({ input }: { input: unknown }): Outcome<z.infer<typeof renderSchema>> {
    const parsed = parseBoundary({ schema: renderSchema, input });
    if (!parsed.ok) return parsed;
    if (parsed.value.components.some(component => unshowablePreviewSource({ component }))) {
        return localFailure({ code: 'invalid_input', message: studioToolFailureText.localPreview });
    }
    const nested = parsed.value.components.findIndex(component => component !== null && typeof component === 'object' && Object.hasOwn(component, 'props'));
    return nested === -1 ? parsed : localFailure({ code: 'invalid_input',
        message: `Invalid components[${nested}${studioToolFailureText.component}` });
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

const tableChart = z.object({ component: z.literal('chart.spec'), spec: z.object({ kind: z.literal('table') }) });

export function confirmChartRender<T>({ result, components }: { result: Outcome<T>; components: readonly unknown[] }): Outcome<T> {
    if (!result.ok) return result;
    const value = result.value;
    const receipt = surfaceAcknowledgementSchema.safeParse(
        typeof value === 'object' && value !== null && 'revision' in value
            ? (({ revision: _revision, ...acknowledgement }) => acknowledgement)(value)
            : value,
    );
    if (!receipt.success) return result;
    if (receipt.data.status === 'failed') return { ok: false, error: receipt.data.error };
    if (receipt.data.status !== 'rendered') return result;
    const tables = components.filter(component => tableChart.safeParse(component).success).length;
    const fallbacks = receipt.data.charts?.filter(chart => chart.renderer === 'table fallback').length ?? 0;
    if (fallbacks > tables)
        return localFailure({ code: 'unavailable', message: studioToolFailureText.chartFallback });
    return result;
}

function isAllowanceProposal({ text }: { text: unknown }): boolean {
    if (typeof text !== 'string' || text.length > 120) return false;
    try { return allowanceProposalSchema.safeParse(JSON.parse(text)).success; } catch { /* Malformed JSON cannot establish a valid allowance proposal. */ return false; }
}

function componentSummary(required: { id: string }) {
    const manifest = assistantUiManifests.find(item => item.id === required.id);
    return { id: required.id, provider: manifest?.provider ?? 'a2ui.basic', capabilities: manifest?.capabilities ?? [required.id.toLowerCase()], description: manifest?.description ?? required.id };
}
function rejectRouteQuery({ input }: { input: unknown }): Outcome<never> {
    const field = input !== null && typeof input === 'object' && Object.hasOwn(input, 'tab') ? 'query.tab' : 'query';
    return localFailure({ code: 'invalid_input', message: 'Invalid ' + field + studioToolFailureText.query });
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
