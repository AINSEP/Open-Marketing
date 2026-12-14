import { useT, type I18nContextValue } from '@jini-ai/ui';
import { interpolate } from '@jini-ai/core/text';
/** Chart snapshot and actual browser acknowledgements; A2uiSurfaceCard owns interpretation. */
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { parseRendererToAgentMessage } from '@jini-ai/protocol/a2ui';
import { DEFAULT_INTERACTIVE_UI_REGISTRY, InteractiveUiRegistry } from '@jini-ai/ui/interactive-ui';
import { createChartProviderRegistry } from '@jini-ai/ui/charts';
import type { ChartProviderRegistry } from '@jini-ai/ui/charts';
import type { A2uiAgentActionOutcome, A2uiSurfaceCardProps } from '@jini-ai/chat/react';
import { a2uiSurfacePayloadSchema, toolCallSchema } from '@open-marketing/contracts';
import type { A2uiSurfacePayload, ConfirmationCard, SurfaceAcknowledgement, ToolResult } from '@open-marketing/contracts';
import { createChartInteractiveRegistry } from '@jini-ai/ui/charts/react';
import { defaultSiteChartProvider } from '../../features/chart-providers/index.js';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';

const surfaceEnglish: I18nContextValue['t'] = (key, vars = {}) => interpolate({ template: key, vars });
const stylesheets: readonly string[] = []; // OM's chart host already owns provider styles.

export const SurfaceRenderContext = createContext<ReturnType<typeof useA2uiSurface> | null>(null);

export function useSurfaceChartRegistry() {
    const { registry, cardKey } = useContext(SurfaceRenderContext)!;
    return { registry, generation: String(cardKey), stylesheets };
}

export interface A2uiSurfaceProps {
    surface: A2uiSurfacePayload; api: StudioApiPort; runtime: StudioRuntime;
    streaming: boolean; succeeded: boolean;
    /** Chat owns one provider snapshot shared by all mounted surfaces. */
    providers?: ChartProviderRegistry;
    siteProvider?: string;
    chartsLoading?: boolean;
    /** A retained surface can mount again without an outstanding server invocation. */
    acknowledgementEnabled?: boolean;
    onPendingApproval?(required: { runId: string; card: ConfirmationCard }): void;
}

/** Read actual renderer DOM: placeholders/refusals never acknowledge a rendered surface. */
export function surfaceRenderStatus(required: { root: HTMLElement | null; surfaceId: string }): 'waiting' | 'rendered' | 'failed' {
    if (!required.root) return 'waiting';
    if (required.root.querySelector('.a2ui-placeholder, .a2ui-surface-refused, .a2ui-surface-notice-refused')) return 'failed';
    const card = required.root.querySelector('[data-a2ui-surface-id]');
    return card?.getAttribute('data-a2ui-surface-id') === required.surfaceId ? 'rendered' : 'waiting';
}

/** Surface actions name catalog tools; the existing server dispatcher supplies their policy.
 * Foreign two-positional-argument callback is wrapped by the hook below.
 * @complexity O(message bytes), <=64 KiB; one write request, no automatic retry.
 */
export async function dispatchSurfaceAction(required: { props: A2uiSurfaceProps; runId: string | undefined; message: unknown; t?: I18nContextValue['t'] }): Promise<A2uiAgentActionOutcome> {
    const t = required.t ?? surfaceEnglish;
    if (!required.props.streaming && !required.props.succeeded) return { ok: false, reason: t('This run is no longer available for surface actions') };
    if (required.runId !== required.props.surface.runId) return { ok: false, reason: t('Surface run mismatch') };
    const parsed = parseRendererToAgentMessage({ raw: required.message });
    if (!parsed.ok || !('action' in parsed.message)) return { ok: false, reason: t('Unsupported surface action') };
    const action = parsed.message.action;
    if (action.surfaceId !== required.props.surface.surfaceId || !required.props.api.tool) return { ok: false, reason: t('Surface tool transport unavailable') };
    const call = toolCallSchema.safeParse({ name: action.name, input: action.context, operationId: required.props.runtime.ids.next({}) });
    if (!call.success) return { ok: false, reason: t('Invalid surface tool call') };
    const result = await required.props.api.tool({ call: call.data, runId: required.props.surface.runId, frontendSessionId: required.props.surface.frontendSessionId });
    if (!result.ok) return { ok: false, reason: t(result.error.message) };
    if (result.value.status === 'completed') return { ok: true };
    return showSurfaceApproval({ props: required.props, result: result.value, t });
}

/** Fetch the exact server card and insert it into A2's existing inline card list. */
async function showSurfaceApproval(required: { props: A2uiSurfaceProps; result: Extract<ToolResult, { status: 'pending' }>; t: I18nContextValue['t'] }): Promise<A2uiAgentActionOutcome> {
    const { result, t } = required;
    if (result.cardId && required.props.api.approvalCard) {
        const card = await required.props.api.approvalCard({ cardId: result.cardId });
        if (!card.ok) return { ok: false, reason: card.error.message };
        if (card.value.cardId !== result.cardId || card.value.operationId !== result.operationId)
            return { ok: false, reason: t('Surface approval card identity mismatch') };
        required.props.onPendingApproval?.({ runId: required.props.surface.runId, card: card.value });
    }
    return { ok: false, reason: t('Owner approval is pending for operation {id}. The action has not completed.', { id: result.operationId }) };
}

/** Immutable chart registry shared with Jini validation/rendering; empty registry uses tables.
 * Ack polling lasts <=5 seconds with injected timers; disposal cancels observation.
 * @example const model = useA2uiSurface({ props, providers });
 * @complexity O(catalog entries); one bounded acknowledgement sequence per mounted surface.
 */
export function useA2uiSurface(required: { props: A2uiSurfaceProps; providers?: ChartProviderRegistry }): {
    root: RefObject<HTMLDivElement | null>; registry: InteractiveUiRegistry;
    onAgentAction: NonNullable<A2uiSurfaceCardProps['onAgentAction']>;
    notice: string; cardKey: number; clock: A2uiSurfaceCardProps['clock'];
} {
    const t = useT();
    const root = useRef<HTMLDivElement>(null);
    const [notice, setNotice] = useState('');
    const fallback = useMemo(() => createChartProviderRegistry({ providers: [] }), []);
    const registry = useMemo(() => createChartInteractiveRegistry({
        registry: new InteractiveUiRegistry({ entries: DEFAULT_INTERACTIVE_UI_REGISTRY.list() }), providers: required.providers ?? fallback,
    }, { siteProvider: required.props.siteProvider || defaultSiteChartProvider }), [required.providers, required.props.siteProvider, fallback]);
    const revision = useRef(0);
    const acknowledgedInvocation = useRef<string | null>(null);
    const surface = required.props.surface;
    // A replacement replays a complete snapshot. Jini's card consumes appended events only.
    const cardKey = useMemo(() => ++revision.current, [registry, surface.invocationId]);
    const chartsLoading = required.props.chartsLoading;
    const acknowledgementEnabled = required.props.acknowledgementEnabled !== false;
    useEffect(() => {
        if (!acknowledgementEnabled || chartsLoading || acknowledgedInvocation.current === surface.invocationId) return;
        const controller = required.props.runtime.abort();
        const report = async ({ status, charts }: { status: SurfaceAcknowledgement['status']; charts?: ChartReceipt[] }) => {
            if (!required.props.api.acknowledgeSurface || controller.signal.aborted) return;
            const identity = { surfaceId: surface.surfaceId, invocationId: surface.invocationId, runId: surface.runId, frontendSessionId: surface.frontendSessionId };
            const result: SurfaceAcknowledgement = status === 'failed'
                ? { ...identity, status, error: { code: 'invalid_input', message: 'Browser renderer refused or did not mount the surface', retryable: false } }
                : status === 'rendered' ? { ...identity, status, charts, placement: surfacePlacement({ root: root.current }) } : { ...identity, status };
            const acknowledged = await required.props.api.acknowledgeSurface({ result });
            if (acknowledged.ok && status !== 'sent') acknowledgedInvocation.current = surface.invocationId;
            if (!acknowledged.ok && !controller.signal.aborted) setNotice('Browser acknowledgement could not reach the server.');
        };
        const observe = async () => {
            if (!a2uiSurfacePayloadSchema.safeParse(surface).success) { await report({ status: 'failed' }); return; }
            await report({ status: 'sent' });
            const deadline = required.props.runtime.clock.now({}) + 5000;
            while (!controller.signal.aborted && required.props.runtime.clock.now({}) < deadline) {
                const status = surfaceRenderStatus({ root: root.current, surfaceId: surface.surfaceId });
                const charts = readChartReceipts({ root: root.current, settled: !required.providers?.list().length });
                if (status === 'failed' || (status === 'rendered' && charts)) { await report({ status, charts }); return; }
                await required.props.runtime.timers.wait({ delayMs: 50, signal: controller.signal });
            }
            if (controller.signal.aborted) return;
            const status = surfaceRenderStatus({ root: root.current, surfaceId: surface.surfaceId });
            const charts = readChartReceipts({ root: root.current, settled: true });
            await report({ status: status === 'rendered' && charts ? 'rendered' : 'failed', charts });
        };
        void observe().catch(() => { if (!controller.signal.aborted) setNotice('Surface observation interrupted.'); });
        return () => controller.abort();
    }, [surface, required.props.api, required.props.runtime, required.providers, registry, chartsLoading, acknowledgementEnabled]);
    const onAgentAction = useMemo<NonNullable<A2uiSurfaceCardProps['onAgentAction']>>(() => (runId, message) =>
        dispatchSurfaceAction({ props: required.props, runId, message, t }), [required.props.api, required.props.runtime, required.props.streaming, required.props.succeeded, required.props.onPendingApproval, surface, t]);
    const sourceClock = required.props.runtime.clock;
    const clock = useMemo(() => ({ nowMs: () => sourceClock.now({}) }), [sourceClock]);
    return { root, registry, onAgentAction, notice, cardKey, clock };
}

function surfacePlacement({ root }: { root: HTMLElement | null }): 'playground' | 'chat' {
    return root?.closest('.playground-render-target') ? 'playground' : 'chat';
}

type ChartReceipt = { renderer: string };

/** Jini hides its table only after the active provider is ready. Read charts in surface order. */
function readChartReceipts({ root, settled }: { root: HTMLElement | null; settled: boolean }): ChartReceipt[] | undefined {
    const charts: ChartReceipt[] = [];
    for (const host of Array.from(root?.querySelectorAll('.jini-chart-host') ?? [])) {
        const fallback = host.querySelector<HTMLElement>('[data-chart-fallback]');
        const id = host.querySelector<HTMLElement>('[data-om-chart-provider]')?.dataset.omChartProvider;
        if (!fallback) return;
        if (fallback.hidden && id) charts.push({ renderer: id });
        else if (!fallback.hidden && (settled || fallback.querySelector('[data-chart-failure]'))) charts.push({ renderer: 'table fallback' });
        else return;
    }
    return charts;
}
