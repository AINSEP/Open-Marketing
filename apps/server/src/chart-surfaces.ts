/** Live OM chart edits reuse the Jini A2UI messages and the browser acknowledgement channel. */
import { z } from 'zod';
import { parseAgentToRendererMessage, type WireComponent } from '@jini-ai/protocol/a2ui';
import { ALL_MANIFESTS } from '@jini-ai/ui/interactive-ui/manifests';
import { CHART_SPEC_COMPONENT_ID, chartCatalogManifests } from '@jini-ai/ui/charts';
import { idSchema, type Outcome, type SurfaceAcknowledgement } from '@open-marketing/contracts';
import { localFailure } from './composition/local-auth.js';

// The browser owns provider selection. Reuse Jini's generic spec manifest in the headless catalog and live edits.
const chartSpec = chartCatalogManifests({ providers: [] }).find(({ id }) => id === CHART_SPEC_COMPONENT_ID)!;
export const assistantUiManifests = [...ALL_MANIFESTS, { ...chartSpec,
    description: 'Draw a chart from { spec: { kind, data, categoryKey, series: [{ key, label? }] } }. For two metrics over the same periods prefer kind "combo" with exactly two series in chronological rows. The first uses bars on the left and the second a line on the right. Put currency codes in labels. Also set axes: { x: { label }, y: { label } } to the real column or metric names with the unit, such as Line item and Clicks (count); Studio draws them beside the axes. Use kind "table" for a breakdown. Studio selects an enabled chart provider or shows the data table.',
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
type Chart = { conversationId: string; receipt: ChartReadback; components: WireComponent[]; previous?: WireComponent[]; editing: boolean };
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

function componentsFrom({ messages }: { messages: readonly unknown[] }): WireComponent[] {
    const update = parseAgentToRendererMessage({ raw: messages[1] });
    return update.ok && 'updateComponents' in update.message ? update.message.updateComponents.components : [];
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
 * @complexity At most 20 surfaces, each already bounded by the render boundary.
 */
export function createLiveChartSurfaces() {
    const byId = new Map<string, Chart>();

    function remember({ conversationId, result, messages }: { conversationId: string; result: SurfaceAcknowledgement; messages: readonly unknown[] }) {
        if (result.status !== 'rendered' || !result.placement || !result.charts?.length) return;
        const components = componentsFrom({ messages });
        if (!components.some(component => chartTypes.has(component.component))) return;
        const receipt = { surfaceId: result.surfaceId, revision: 1, placement: result.placement, charts: result.charts };
        byId.set(result.surfaceId, { conversationId, receipt, components, editing: false });
        if (byId.size > 20) byId.delete(byId.keys().next().value!);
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

    return { remember, read, applyEdit };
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
