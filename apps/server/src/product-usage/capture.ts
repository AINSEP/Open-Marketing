/** Turns things the server already sees into usage events, so feature code stays unaware of them. */
import type { ConfirmationExchangePort } from '@open-marketing/safety';
import { campaignActivationName, type AssistantRunSurface, type CaptureEvent, type ProductUsageEvent } from '@open-marketing/contracts';
import type { Addons } from '../addons.js';
import type { Integrations } from '../integrations.js';
import type { ToolOperationStore } from '../tool-operations.js';
import type { TrackUsage } from './usage.js';

/** Screens opened and page crashes, from the events Studio already reports. */
export function usageFromRecentEvent({ event }: { event: CaptureEvent }): ProductUsageEvent | undefined {
    if (event.name === 'screen.viewed') return { name: 'screen_opened', properties: { screen: event.screen } };
    if (event.name === 'studio.render_crash') return { name: 'app_error', properties: { kind: 'render_crash', screen: event.screen } };
    if (event.name === 'studio.uncaught_error') return { name: 'app_error', properties: { kind: 'uncaught_error', screen: event.screen } };
    return undefined;
}

/** Counts a Studio event when it is one of the listed actions. */
export function trackRecentEvent({ event, track }: { event: CaptureEvent; track: TrackUsage }): void {
    const used = usageFromRecentEvent({ event });
    if (used) track(used);
}

const toolEvents = new Map<string, ProductUsageEvent>([
    ['om_campaign_create_paused', { name: 'campaign_created' }], ['om_campaign_save_local', { name: 'campaign_created' }],
    [campaignActivationName, { name: 'campaign_activated' }],
    ['om_posts_schedule', { name: 'post_scheduled' }],
    ['om_message_send', { name: 'message_sent' }], ['om_audience_segment_send', { name: 'message_sent' }],
    ['om_forms_publish', { name: 'form_published' }],
    ['om_creative_generate', { name: 'media_generated' }],
    ['om_leads_add', { name: 'contact_added' }],
    ['om_doc_create', { name: 'document_created', properties: { kind: 'document' } }],
    ['om_sheet_create', { name: 'document_created', properties: { kind: 'spreadsheet' } }],
    ['om_deck_create', { name: 'document_created', properties: { kind: 'slides' } }],
]);
const toolOutcomes: Readonly<Record<string, string | undefined>> = { completed: 'done', failed: 'failed' };
const rememberedOperations = 1000;

/** One event per finished tool operation, read from the receipt that was just saved. */
export function withToolUsage({ store, track }: { store: ToolOperationStore; track: TrackUsage }): ToolOperationStore {
    const seen = new Set<string>();
    const report = ({ name, status, operationId }: { name: string; status: string; operationId: string }) => {
        const event = toolEvents.get(name);
        const outcome = toolOutcomes[status];
        if (!event || !outcome || seen.has(operationId)) return;
        seen.add(operationId);
        if (seen.size > rememberedOperations) seen.delete(seen.values().next().value!);
        track({ name: event.name, properties: { ...event.properties, outcome } });
    };
    return { ...store, async save(input) {
        const { name } = input.operation.call;
        const { status, operationId } = input.operation.state;
        const saved = await store.save(input);
        if (saved.ok) report({ name, status, operationId });
        return saved;
    } };
}

export function withApprovalUsage({ confirmations, track }: { confirmations: ConfirmationExchangePort; track: TrackUsage }): ConfirmationExchangePort {
    return { ...confirmations, async confirm(input, optional) {
        const confirmed = await confirmations.confirm(input, optional);
        if (confirmed.ok) track({ name: 'approval_answered', properties: { choice: input.response.choice } });
        return confirmed;
    } };
}

/** Saved keys and finished sign-ins; only the way of connecting is reported, never the service. */
export function withConnectionUsage({ integrations, track }: { integrations: Integrations; track: TrackUsage }): Integrations {
    const report = ({ ok, kind }: { ok: boolean; kind: 'key' | 'sign_in' }) => track({ name: ok ? 'connection_added' : 'connection_failed', properties: { kind } });
    return { ...integrations,
        async connect(input, optional) {
            const connected = await integrations.connect(input, optional);
            report({ ok: connected.ok, kind: 'key' });
            return connected;
        },
        async completeOAuth(input, optional) {
            const connected = await integrations.completeOAuth(input, optional);
            report({ ok: connected.ok, kind: 'sign_in' });
            return connected;
        },
    };
}

export function withInstallUsage<Service extends Pick<Addons, 'install'>>({ addons, track }: { addons: Service | undefined; track: TrackUsage }): Service | undefined {
    if (!addons) return undefined;
    return { ...addons, async install(input: Parameters<Addons['install']>[0], optional?: Parameters<Addons['install']>[1]) {
        const installed = await addons.install(input, optional);
        const kind = installed.ok ? installed.value.kind : input.request.kind;
        track({ name: 'addon_installed', properties: { ...(kind ? { kind } : {}), outcome: installed.ok ? 'done' : 'failed' } });
        return installed;
    } };
}

/** The screen a turn was sent from, kept to four fixed places so no screen detail travels. */
export function runSurface({ automation, screen }: { automation?: boolean; screen?: { page: string } }): AssistantRunSurface {
    if (automation) return 'automation';
    if (!screen) return 'other';
    return screen.page === '/chat' ? 'chat_page' : 'chat_panel';
}
const runOutcomes = { completed: 'succeeded', cancelled: 'stopped', interrupted: 'failed' } as const;
export type ObservedRun = { runId: string; status: 'started' | keyof typeof runOutcomes; surface?: AssistantRunSurface };
/** One assistant turn: its start, then how it ended. The surface is remembered until the turn ends;
 * a turn that outlives a restart is counted without one. */
export function assistantRunUsage({ track }: { track: TrackUsage }) {
    const open = new Map<string, AssistantRunSurface>();
    return ({ runId, status, surface }: ObservedRun) => {
        if (status === 'started') {
            if (surface) open.set(runId, surface);
            if (open.size > rememberedOperations) open.delete(open.keys().next().value!);
            track({ name: 'assistant_run_started', properties: surface ? { surface } : {} });
            return;
        }
        const from = open.get(runId);
        open.delete(runId);
        track({ name: 'assistant_run_finished', properties: { outcome: runOutcomes[status], ...(from ? { surface: from } : {}) } });
    };
}
