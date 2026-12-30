import { useT, type I18nContextValue } from '@jini-ai/ui';
import { interpolate } from '@jini-ai/core/text';
/** Chart snapshot and actual browser acknowledgements; A2uiSurfaceCard owns interpretation. */
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { RefCallback } from 'react';
import { parseRendererToAgentMessage } from '@jini-ai/protocol/a2ui';
import type { InteractiveUiRegistry } from '@jini-ai/ui/interactive-ui';
import { createChartProviderRegistry } from '@jini-ai/ui/charts';
import type { ChartProviderRegistry } from '@jini-ai/ui/charts';
import type { A2uiAgentActionOutcome, A2uiSurfaceCardProps } from '@jini-ai/chat/react';
import { toolCallSchema } from '@open-marketing/contracts';
import type { A2uiSurfacePayload, ConfirmationCard, SurfaceAcknowledgement, ToolResult } from '@open-marketing/contracts';
import { defaultSiteChartProvider, reportRegistry } from '../../features/chart-providers/index.js';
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
 * Observe actual settlement, including after the server returns a delivery receipt.
 * @example const model = useA2uiSurface({ props, providers });
 * @complexity O(catalog entries); one bounded acknowledgement sequence per mounted surface.
 */
export function useA2uiSurface(required: { props: A2uiSurfaceProps; providers?: ChartProviderRegistry }): {
    root: RefCallback<HTMLDivElement>; registry: InteractiveUiRegistry;
    onAgentAction: NonNullable<A2uiSurfaceCardProps['onAgentAction']>;
    notice: string; cardKey: number; clock: A2uiSurfaceCardProps['clock'];
} {
    const t = useT();
    const [element, setElement] = useState<HTMLDivElement | null>(null);
    const [notice, setNotice] = useState('');
    const fallback = useMemo(() => createChartProviderRegistry({ providers: [] }), []);
    const chartsLoading = required.props.chartsLoading;
    const registry = useMemo(() => reportRegistry({ providers: required.providers ?? fallback, loading: chartsLoading,
        siteProvider: required.props.siteProvider || defaultSiteChartProvider }),
        [required.providers, required.props.siteProvider, chartsLoading, fallback]);
    const revision = useRef(0);
    const terminalInvocation = useRef<string | null>(null);
    const deliveredInvocation = useRef<string | null>(null);
    const observedInvocation = useRef<string | null>(null);
    const surface = required.props.surface;
    // A replacement replays a complete snapshot. Jini's card consumes appended events only.
    const cardKey = useMemo(() => ++revision.current, [registry, surface.invocationId]);
    const acknowledgementEnabled = required.props.acknowledgementEnabled !== false;
    useEffect(() => {
        if (acknowledgementEnabled) observedInvocation.current = surface.invocationId;
        if (observedInvocation.current !== surface.invocationId || terminalInvocation.current === surface.invocationId || chartsLoading) return;
        const Observer = element?.ownerDocument.defaultView?.MutationObserver;
        const acknowledge = required.props.api.acknowledgeSurface;
        if (!element || !Observer || !acknowledge) return;
        let active = true;
        const identity = { surfaceId: surface.surfaceId, invocationId: surface.invocationId, runId: surface.runId, frontendSessionId: surface.frontendSessionId };
        const report = async ({ result }: { result: SurfaceAcknowledgement }) => {
            const acknowledged = await acknowledge({ result });
            if (!active || result.status === 'sent') return;
            if (!acknowledged.ok) setNotice(acknowledged.error.message);
        };
        const observe = () => {
            const receipt = inspectSurface({ element, identity });
            if (!receipt) return;
            observer.disconnect();
            terminalInvocation.current = surface.invocationId;
            void report({ result: receipt }).catch(function () {
                const error: unknown = arguments[0];
                if (active) setNotice(error instanceof Error ? error.message : String(error));
            });
        };
        const observer = new Observer(observe);
        observer.observe(element, { subtree: true, attributes: true, childList: true, characterData: true });
        if (deliveredInvocation.current !== surface.invocationId) {
            deliveredInvocation.current = surface.invocationId;
            void report({ result: { ...identity, status: 'sent' } }).catch((error: unknown) => {
                // The drawn or failed receipt still follows, so nothing on screen depends on this one.
                console.warn('The surface delivery receipt was not recorded.', error);
            });
        }
        observe();
        return () => { active = false; observer.disconnect(); };
    }, [surface, required.props.api, registry, chartsLoading, acknowledgementEnabled, element]);
    const onAgentAction = useMemo<NonNullable<A2uiSurfaceCardProps['onAgentAction']>>(() => (runId, message) =>
        dispatchSurfaceAction({ props: required.props, runId, message, t }), [required.props.api, required.props.runtime, required.props.streaming, required.props.succeeded, required.props.onPendingApproval, surface, t]);
    const sourceClock = required.props.runtime.clock;
    const clock = useMemo(() => ({ nowMs: () => sourceClock.now({}) }), [sourceClock]);
    return { root: setElement, registry, onAgentAction, notice, cardKey, clock };
}

type ChartReceipt = { renderer: string };
type ReceiptIdentity = Pick<SurfaceAcknowledgement, 'surfaceId' | 'invocationId' | 'runId' | 'frontendSessionId'>;

function inspectSurface({ element, identity }: { element: HTMLElement; identity: ReceiptIdentity }): SurfaceAcknowledgement | undefined {
    const status = surfaceRenderStatus({ root: element, surfaceId: identity.surfaceId });
    const refusal = element.querySelector('.a2ui-surface-refused, .a2ui-surface-notice-refused, .a2ui-placeholder');
    const failedChart = element.querySelector('.jini-chart-host[aria-busy="false"] [data-chart-fallback]:not([hidden]) [data-chart-failure]');
    const message = refusal?.textContent?.trim() || failedChart?.getAttribute('data-chart-failure');
    if (status === 'failed' || message) return { ...identity, status: 'failed',
        error: { code: 'invalid_input', message: (message || 'Browser renderer refused the surface').slice(0, 1024), retryable: false } };
    if (status !== 'rendered') return;
    const charts = readChartReceipts({ root: element });
    if (charts) return { ...identity, status, charts, placement: element.closest('.playground-render-target') ? 'playground' : 'chat' };
}

/** Jini hides its table only after the active provider is ready. Read charts in surface order. */
function readChartReceipts({ root }: { root: HTMLElement }): ChartReceipt[] | undefined {
    const charts: ChartReceipt[] = [];
    for (const host of root.querySelectorAll<HTMLElement>('.jini-chart-host')) {
        const receipt = readChartReceipt({ host });
        if (!receipt) return;
        charts.push(receipt);
    }
    return charts;
}

function readChartReceipt({ host }: { host: HTMLElement }): ChartReceipt | undefined {
    if (host.hasAttribute('data-om-chart-empty')) return { renderer: 'no data' };
    const fallback = host.querySelector<HTMLElement>('[data-chart-fallback]');
    if (!fallback) return;
    if (fallback.hidden) {
        const renderer = host.querySelector<HTMLElement>('[data-om-chart-provider]')?.dataset.omChartProvider;
        return renderer ? { renderer } : undefined;
    }
    if (host.getAttribute('aria-busy') === 'false') return { renderer: 'table fallback' };
}
