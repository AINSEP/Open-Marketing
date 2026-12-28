/** Live OM chart edits reuse the Jini A2UI messages and the browser acknowledgement channel. */
import { z } from 'zod';
import { parseAgentToRendererMessage, type WireComponent } from '@jini-ai/protocol/a2ui';
import { ALL_MANIFESTS } from '@jini-ai/ui/interactive-ui/manifests';
import { CHART_SPEC_COMPONENT_ID, chartCatalogManifests } from '@jini-ai/ui/charts';
import { idSchema, surfaceAcknowledgementSchema, toolCallSchema, toolResultSchema, type Outcome, type SurfaceAcknowledgement } from '@open-marketing/contracts';
import { localFailure } from './composition/local-auth.js';

// The browser owns provider selection. Reuse Jini's generic spec manifest in the headless catalog and live edits.
const chartSpec = chartCatalogManifests({ providers: [] }).find(({ id }) => id === CHART_SPEC_COMPONENT_ID)!;
export const assistantUiManifests = [...ALL_MANIFESTS, { ...chartSpec,
    description: 'Draw a chart from { spec: { kind, data, categoryKey, series: [{ key, label? }] } }. Use kind "funnel" for ordered stages with one nonnegative series and at least one positive value. Use kind "heatmap" for a grid with a categoryKey for the horizontal axis and one numeric series per vertical category. Leave missing heatmap cells null. Use kind "combo" for two or more metrics on the same categories. The first series uses bars and the left axis. Every subsequent series uses a line and the right axis (axes.y2). Use chronological rows for time periods. Say what each column means in spec.columns by data key: { meaning: { kind: "date" } }, { kind: "currency", code: "USD" }, { kind: "percent", scale: "fraction" or "whole" } or { kind: "number" }; add missing: "gap" when rows may lack a value. Put currency codes in labels too. Also set axes: { x: { label }, y: { label } } to the real column or metric names with the unit, such as Line item and Clicks (count); Studio draws them beside the axes. Use kind "table" for a breakdown. Studio selects an enabled chart provider or shows the data table.',
}];

export const chartSurfaceInputSchema = z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('read').describe('Inspect a settled live chart.'), surfaceId: idSchema.optional().describe('Chart to inspect. Omit to read the latest one.') }),
    z.strictObject({ action: z.literal('remove_note').describe('Remove one standalone text note.'), surfaceId: idSchema.describe('Live chart surface ID.'), revision: z.number().int().positive().describe('Latest revision from the chart readback.'), componentId: idSchema.describe('Text component ID from the chart readback.') }),
    z.strictObject({ action: z.literal('replace').describe('Replace the chart and its displayed elements.'), surfaceId: idSchema.describe('Live chart surface ID.'), revision: z.number().int().positive().describe('Latest revision from the chart readback.'),
        components: z.array(z.record(z.string(), z.unknown())).min(1).max(100).describe('Complete replacement chart component list.') }),
    z.strictObject({ action: z.literal('undo').describe('Restore the previous contents of the chart.'), surfaceId: idSchema.describe('Live chart surface ID.'), revision: z.number().int().positive().describe('Current revision from the chart readback.') }),
]);
export type ChartSurfaceInput = z.infer<typeof chartSurfaceInputSchema>;
type ChartEdit = Exclude<ChartSurfaceInput, { action: 'read' }>;
type Rendered = Extract<SurfaceAcknowledgement, { status: 'rendered' }>;
type ChartReadback = { surfaceId: string; revision: number; placement: NonNullable<Rendered['placement']>; charts: NonNullable<Rendered['charts']> };
type DrawnSurface = { origin: Rendered; components: WireComponent[] };
type Chart = { conversationId: string; receipt: ChartReadback; components: WireComponent[]; previous?: WireComponent[]; origin: Rendered; editing: boolean };
const chartTypes = new Set(assistantUiManifests.filter(manifest => manifest.capabilities.includes('chart')).map(manifest => manifest.id));

/** The readback `read` returns, validated before a render follows it in place. */
export const chartReadbackSchema = z.strictObject({ surfaceId: idSchema, revision: z.number().int().positive(),
    placement: z.enum(['chat', 'playground']), charts: z.array(z.strictObject({ renderer: idSchema })),
    text: z.array(z.strictObject({ id: idSchema, text: z.string() })), canUndo: z.boolean() });

/** The declared components when a render includes a chart, so a targeted render can
 * replace a live chart card in place.
 * @complexity O(c), c <=100 declared components.
 */
export function chartRender({ components }: { components: readonly unknown[] }): Record<string, unknown>[] | undefined {
    const records = components.every(component => component !== null && typeof component === 'object' && !Array.isArray(component))
        ? components as Record<string, unknown>[] : undefined;
    return records?.some(component => chartTypes.has(String(component.component))) ? records : undefined;
}

function componentsFrom({ message }: { message: unknown }): WireComponent[] {
    const update = parseAgentToRendererMessage({ raw: message });
    return update.ok && 'updateComponents' in update.message ? update.message.updateComponents.components : [];
}

export function surfaceHasChart({ messages }: { messages: readonly unknown[] }): boolean {
    return Boolean(chartRender({ components: componentsFrom({ message: messages[1] }) }));
}

function removableText({ component }: { component: WireComponent }): boolean {
    return component.component === 'Text' && component.id !== 'root' && typeof component.text === 'string';
}

/** A remove-note edit changes only one Text leaf and its list references, never the chart data. */
function withoutNote({ components, id }: { components: WireComponent[]; id: string }): Outcome<WireComponent[]> {
    const note = components.find(component => component.id === id);
    if (!note || !removableText({ component: note }) || components.some(component => component.child === id))
        return localFailure({ code: 'invalid_input', message: 'Choose a standalone text note from the chart readback' });
    return { ok: true, value: components.filter(component => component.id !== id).map(component => Array.isArray(component.children)
        ? { ...component, children: component.children.filter(child => child !== id) } : component) };
}

/** A bounded live projection per authenticated frontend, not a chart persistence store.
 * @complexity At most `limit` surfaces, each already bounded by the render boundary.
 */
export function createLiveChartSurfaces({ limit = 100 }: { limit?: number } = {}) {
    const byId = new Map<string, Chart>();

    function remember({ conversationId, result, messages }: { conversationId: string; result: SurfaceAcknowledgement; messages: readonly unknown[] }) {
        rememberComponents({ conversationId, result, components: componentsFrom({ message: messages[1] }) });
    }

    function rememberComponents({ conversationId, result, components }: { conversationId: string; result: SurfaceAcknowledgement; components: WireComponent[] }) {
        if (result.status !== 'rendered' || !result.placement || !result.charts?.length || !chartRender({ components })) return;
        const receipt = { surfaceId: result.surfaceId, revision: 1, placement: result.placement, charts: result.charts };
        byId.set(result.surfaceId, { conversationId, receipt, components, origin: result, editing: false });
        if (byId.size > limit) byId.delete(byId.keys().next().value!);
    }

    function restore({ conversationId, operations }: { conversationId: string; operations: readonly unknown[] }) {
        for (const operation of operations) {
            const saved = savedSurfaceOperation({ operation });
            if (saved) replay({ conversationId, saved });
        }
    }

    function replay({ conversationId, saved }: { conversationId: string; saved: SavedSurfaceOperation }) {
        const { ack, revision, input } = saved;
        if (input.action === 'create') {
            if (!byId.has(ack.surfaceId)) rememberComponents({ conversationId, result: ack, components: input.components });
            return;
        }
        replayEdit({ chart: byId.get(ack.surfaceId), conversationId, ack, revision, input });
    }

    function snapshots({ conversationId }: { conversationId: string }) {
        return [...byId.values()].filter(chart => chart.conversationId === conversationId && !chart.editing)
            .map(({ origin, components }) => ({ origin, components }));
    }

    function read({ conversationId, surfaceId }: { conversationId: string; surfaceId?: string }) {
        const chart = surfaceId ? byId.get(surfaceId) : [...byId.values()].findLast(item => item.conversationId === conversationId);
        if (!chart || chart.conversationId !== conversationId || chart.editing) return localFailure({ code: 'unavailable', message: 'No settled chart in this live conversation' });
        const text = chart.components.filter(component => removableText({ component })).map(component => ({ id: component.id, text: component.text }));
        return { ok: true as const, value: { ...chart.receipt, text, canUndo: chart.previous !== undefined } };
    }

    async function applyEdit({ conversationId, edit, replace }: {
        conversationId: string; edit: ChartEdit;
        replace(required: { surfaceId: string; components: WireComponent[] }): Promise<Outcome<SurfaceAcknowledgement>>;
    }) {
        const chart = byId.get(edit.surfaceId);
        if (!chart || chart.conversationId !== conversationId)
            return localFailure({ code: 'unavailable', message: 'Chart is not available in this live conversation' });
        if (chart.editing || chart.receipt.revision !== edit.revision)
            return localFailure({ code: 'conflict', message: 'Chart revision changed. Read the live chart again before editing.' });
        const next = editedComponents({ chart, edit });
        if (!next.ok) return next;
        const previous = edit.action === 'undo' ? undefined : chart.components;
        chart.editing = true;
        try {
            const result = await replace({ surfaceId: edit.surfaceId, components: next.value });
            return confirmReplacement({ chart, result, components: next.value, previous });
        } finally {
            if (chart.editing) byId.delete(edit.surfaceId);
        }
    }

    return { remember, restore, snapshots, read, applyEdit };
}

const savedChartOperation = z.object({ call: toolCallSchema, result: toolResultSchema });
const savedRender = z.object({ components: z.array(z.unknown()).min(1).max(100), target: idSchema.optional() });
const savedResult = z.looseObject({ revision: z.number().int().positive().optional() });

function savedAcknowledgement({ output }: { output: unknown }) {
    const fields = savedResult.safeParse(output).data;
    if (!fields) return;
    const { revision, ...rest } = fields;
    const ack = surfaceAcknowledgementSchema.safeParse(rest).data;
    if (ack?.status === 'rendered') return { ack, revision };
}

type SavedSurfaceOperation = NonNullable<ReturnType<typeof savedSurfaceOperation>>;
type SavedEdit = Omit<Extract<ChartEdit, { action: 'replace' }>, 'revision'> & { revision?: number } | ChartEdit;

/** A completed, browser-confirmed render or edit read back from the saved chat. */
function savedSurfaceOperation({ operation }: { operation: unknown }) {
    const saved = savedChartOperation.safeParse(operation).data;
    if (saved?.result.status !== 'completed') return;
    const acknowledgement = savedAcknowledgement({ output: saved.result.output });
    if (!acknowledgement) return;
    const input = chartOperationInput({ call: saved.call, surfaceId: acknowledgement.ack.surfaceId });
    if (input) return { ...acknowledgement, input };
}

/** Everything a reopened conversation shows again, in the order first drawn: charts at their latest
 * edit, and other displays (headline cards, tables) as drawn. Only charts take part in live read and edit.
 * @complexity O(saved operations).
 */
export function restoredDisplays({ conversationId, operations }: { conversationId: string; operations: readonly unknown[] }): DrawnSurface[] {
    const charts = createLiveChartSurfaces({ limit: operations.length });
    charts.restore({ conversationId, operations });
    const settled = new Map(charts.snapshots({ conversationId }).map(chart => [chart.origin.surfaceId, chart]));
    const drawn = new Map<string, DrawnSurface>();
    for (const operation of operations) {
        const saved = savedSurfaceOperation({ operation });
        if (saved?.input.action !== 'create' || drawn.has(saved.ack.surfaceId)) continue;
        drawn.set(saved.ack.surfaceId, settled.get(saved.ack.surfaceId) ?? { origin: saved.ack, components: saved.input.components });
    }
    return [...drawn.values()];
}

function replayEdit({ chart, conversationId, ack, revision, input }: {
    chart?: Chart; conversationId: string; ack: Rendered; revision?: number; input: SavedEdit;
}) {
    if (!chart || chart.conversationId !== conversationId || chart.editing || revision !== chart.receipt.revision + 1) return;
    const edit = { ...input, revision: input.revision ?? chart.receipt.revision };
    const next = editedComponents({ chart, edit });
    if (edit.revision !== chart.receipt.revision || !next.ok) return;
    confirmReplacement({ chart, result: { ok: true, value: ack }, components: next.value,
        previous: edit.action === 'undo' ? undefined : chart.components });
}

function chartOperationInput({ call, surfaceId }: { call: z.output<typeof toolCallSchema>; surfaceId: string }):
    { action: 'create'; components: WireComponent[] } | SavedEdit | undefined {
    if (call.name === 'assistant_chart_surface') {
        const edit = chartSurfaceInputSchema.safeParse(call.input).data;
        if (edit && edit.action !== 'read' && edit.surfaceId === surfaceId) return edit;
        return;
    }
    if (call.name !== 'assistant_render_ui') return;
    const render = savedRender.safeParse(call.input).data;
    if (!render || (render.target && render.target !== surfaceId)) return;
    const components = componentsFrom({ message: { version: 'v1.0', updateComponents: { surfaceId, components: render.components } } });
    return render.target ? { action: 'replace', surfaceId, components } : { action: 'create', components };
}

function editedComponents({ chart, edit }: { chart: Chart; edit: ChartEdit }): Outcome<WireComponent[]> {
    if (edit.action === 'remove_note') return withoutNote({ components: chart.components, id: edit.componentId });
    if (edit.action === 'replace') return { ok: true, value: edit.components as WireComponent[] };
    if (chart.previous) return { ok: true, value: chart.previous };
    return localFailure({ code: 'unavailable', message: 'There is no chart edit to undo.' });
}

function confirmReplacement({ chart, result, components, previous }: {
    chart: Chart; result: Outcome<SurfaceAcknowledgement>; components: WireComponent[]; previous?: WireComponent[];
}) {
    if (!result.ok) return result;
    const ack = result.value;
    if (ack.status !== 'rendered' || !ack.placement || !ack.charts?.length || ack.surfaceId !== chart.receipt.surfaceId)
        return localFailure({ code: 'unavailable', message: 'The replacement was not confirmed by the chart renderer' });
    chart.receipt = { surfaceId: ack.surfaceId, revision: chart.receipt.revision + 1, placement: ack.placement, charts: ack.charts };
    chart.components = components;
    chart.previous = previous;
    chart.editing = false;
    return { ok: true as const, value: { ...ack, ...chart.receipt } };
}
