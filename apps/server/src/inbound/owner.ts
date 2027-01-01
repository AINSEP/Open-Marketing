import { helperEventForChat } from '../assistant-helper-status.js';
import { diagnosticRetentionPath, diagnosticRetentionSettingsSchema, diagnosticRetentionViewSchema } from '@open-marketing/contracts';
import type { DiagnosticRetention } from '../composition/diagnostic-retention.js';
import { databaseBackupPath, databaseBackupSettingsSchema, databaseBackupViewSchema } from '@open-marketing/contracts';
import type { DatabaseBackup } from '../composition/database-backup.js';
import { conversationDispositionSchema, conversationMoveSchema, conversationSeedSchema } from '@open-marketing/contracts';
import type { ObservabilityService } from '../observability/service.js';
import { audienceEmailQuerySchema, audienceEmailsSchema } from '@open-marketing/contracts';
import type { bindAudienceEmails } from '../composition/audience-emails.js';
import { handleObservabilityRequest } from './observability.js';
import { matchesRoute } from './route-match.js';
import { handleAddonRequest } from './addons.js';
import { handleIntegrationRequest } from './integrations.js';
import type { MediaLibrary } from '@open-marketing/media-library';
import type { ChatMedia } from '../composition/catalog.js';
import type { InspectableAddons } from './addons.js';
import type { Integrations } from '../integrations.js';
/** Owner HTTP translation. Authentication/scope are supplied by the local server dispatcher. */
import { z } from 'zod';
import { guardUserText, redactUserText } from '@jini-ai/chat';
import type { createRecentEvents } from '../recent-events.js';
import { captureEventSchema, memorySnapshotSchema, recentEventsSchema, redactKeepingSafeIds, workspaceLanguagePath, workspaceLanguageSchema, type Locale } from '@open-marketing/contracts';
import { productUsageSettingsSchema } from '@open-marketing/contracts';
import type { UsageSwitch } from '../product-usage/settings.js';
import type { UiFrontendPort } from '../ui-tools.js';
import type { FrontendSessions } from './frontend.js';
import type { AssistantRunRequest } from '@open-marketing/contracts';
import { surfaceAcknowledgementSchema } from '@open-marketing/contracts';
import type { ClockPort, IdPort } from '@open-marketing/contracts';
import { chatAttachmentSchema, chatMaxAttachments, chatUploadKind, assistantRunRequestSchema, assistantRunRequestError, assistantSettingsSchema, approvalResponseSchema, conversationCursorSchema, idSchema, pageQuerySchema, parseBoundary, toolCallSchema, toolDescriptorSchema, toolOperationSchema, toolPageSchema, toolResultSchema, toolSearchSchema } from '@open-marketing/contracts';
import type { ApproverRef, CallContext, CallOptions, Outcome, PageQuery, StudioContribution } from '@open-marketing/contracts';
import type { FormSubjectPort } from '@open-marketing/forms';
import type { AuditService } from '@open-marketing/audit';
import { readStudioActivity, type ReadActivityTools } from './studio-activity.js';
import { stageSchema as leadStageInputSchema, type LeadsService } from '@open-marketing/leads';
import { missingItems, type CampaignDetail } from '@open-marketing/campaigns';
import type { CampaignRecord, CampaignRepoPort, NeutralCampaignRecord } from '@open-marketing/campaigns';
import type { CampaignDeploymentSummary } from '../composition/agent-plugin-backends.js';
import type { ConfirmationExchangePort, SafetyRepoPort } from '@open-marketing/safety';
import { routes } from '../cli/http.js';
import { readCard } from '../cli/approval.js';
import { localFailure } from '../composition/local-auth.js';
import type { HttpRequest, HttpResponse } from '../ports.js';
import type { Conversations } from '../conversations.js';
import type { bindOwnerLanguage } from '../owner-language.js';
import type { OwnerRunPort } from '../ports.js';
import type { AssistantHelperStatus } from '@open-marketing/contracts';
import type { OmTools } from '../om-tool-types.js';
import type { ConnectorGrantInstaller } from '../om-tools/connector-grants.js';
import { listOwnerMedia, ownerMediaResource, uploadOwnerMedia } from './media.js';
import type { OwnerMedia } from './media.js';
import type { bindAlerts } from '../composition/alerts.js';

/** Existing owning repositories/exchange; tests inject the same public memory adapters. */
export interface OwnerServices {
    databaseBackup?: DatabaseBackup;
    diagnosticRetention?: DiagnosticRetention;
    readonly contributions?: readonly StudioContribution[];
    /** Trusted composition identity, never populated from HTTP bodies or agent credentials. */
    readonly approver?: ApproverRef;
    /** Local write mode, shown to the owner; the plugin backend enforces it separately. */
    recentEvents?: ReturnType<typeof createRecentEvents>;
    /** OM's own memory and CPU; read-only. */
    memory?: { get(input: { panelOpen: boolean }): Promise<import('@open-marketing/contracts').MemorySnapshot> };
    ui?: { runtime: { clock: ClockPort; ids: IdPort }; frontend?: UiFrontendPort; sessions?: FrontendSessions };
    readonly campaigns: CampaignRepoPort;
    campaignDeployments?: (required: { context: CallContext; drafts: readonly { campaignId: string; draftOperationId: string }[] }, optional?: CallOptions) => Promise<Outcome<CampaignDeploymentSummary[]>>;
    readonly safety: SafetyRepoPort;
    budgetAlerts?: import('./budget-alerts.js').BudgetAlertSettingsPort;
    accountLabel?(required: { context: CallContext; accountId: string }, optional?: CallOptions): Promise<Outcome<string>>;
    readonly confirmations: ConfirmationExchangePort;
    formSubjects?: Pick<FormSubjectPort, 'list'>;
    audit?: AuditService;
    readActivityTools?: ReadActivityTools;
    leads?: LeadsService;
    runs?: Omit<OwnerRunPort, 'start'> & {
        start(required: Parameters<OwnerRunPort['start']>[0], optional?: Omit<AssistantRunRequest, 'prompt'> & { authenticatedOwner?: boolean }): ReturnType<OwnerRunPort['start']>;
    };
    media?: Pick<MediaLibrary, 'uploadImage'> & Partial<Pick<ChatMedia, 'uploadAttachment' | 'rollbackAttachments' | 'uploadPackage'>>;
    mediaLibrary?: OwnerMedia;
    conversations?: Conversations;
    assistantHelper?: {
        state(required: Record<string, never>): AssistantHelperStatus['state'];
        restart(required: { context: CallContext }): Promise<Outcome<AssistantHelperStatus>>;
    };
    isAuthenticatedOwnerRun?(input: { context: CallContext }): boolean;
    connectorGrantInstaller?: ConnectorGrantInstaller;
    audienceEmails?: ReturnType<typeof bindAudienceEmails>;
    ownerLanguage?: ReturnType<typeof bindOwnerLanguage>;
    /** The anonymous usage switch. */
    usage?: UsageSwitch;
    addons?: InspectableAddons;
    handleChartRequest?: (required: { request: HttpRequest; context: CallContext }) => Promise<HttpResponse>;
    /** Jini Scheduler fragment and declared assets. */
    handleSchedulerRequest?: (required: { request: HttpRequest; context: CallContext }) => Promise<HttpResponse>;
    /** Jini Calendar fragment and declared assets; absent until serve.ts supplies the calendar plugin. */
    handleCalendarRequest?: (required: { request: HttpRequest; context: CallContext }) => Promise<HttpResponse>;
    /** Jini Office page, assets and slide commands; absent until serve.ts supplies the office plugin. */
    handleOfficeRequest?: (required: { request: HttpRequest; context: CallContext }) => Promise<HttpResponse>;
    /** Browser driver owner routes (state, Stop-all, resume, site rules, backend choice); composition/browser.ts. */
    handleBrowserRequest?: (required: { request: HttpRequest; context: CallContext; tools?: Pick<OmTools, 'dispatch'> }) => Promise<HttpResponse>;
    integrations?: Integrations;
    tokenPaste?: ReturnType<typeof import('../integration-connection-card.js').createTokenPaste>;
    tools?: OmTools;
    alerts?: Pick<ReturnType<typeof bindAlerts>, 'list' | 'acknowledge'>;
    observability?: ObservabilityService;
}
type OwnerInput = { request: HttpRequest; context: CallContext; services: OwnerServices; authenticatedOwner?: boolean };
type CampaignRow = z.infer<typeof routes.campaigns.schema>["items"][number];
/** Map Outcomes consistently; validate successes using the same schema the CLI reads. */
export function respond<T>(required: { outcome: Outcome<T>; schema: z.ZodType<T> }): HttpResponse {
    const result = required.outcome.ok ? parseBoundary({ schema: required.schema, input: required.outcome.value }) : required.outcome;
    if (result.ok) return { status: 200, body: result };
    if (result.error.code === 'limit_exceeded' && result.error.retryable) {
        const { retryAfterSeconds } = result.error;
        return { status: 429, body: result, ...(retryAfterSeconds === undefined ? {} : { headers: { 'retry-after': String(retryAfterSeconds) } }) };
    }
    const status = { invalid_input: 400, unauthenticated: 401, forbidden: 403, expired: 409, conflict: 409,
        limit_exceeded: 413, unavailable: 503, not_implemented: 503, cancelled: 409, protocol_mismatch: 502 }[result.error.code];
    return { status, body: result };
}

/** Unique query fields were checked at transport; route rejects extras and enforces limit 1..100. */
function pageQuery(required: { request: HttpRequest }, { cursor = pageQuerySchema.shape.cursor.unwrap() }: { cursor?: typeof idSchema } = {}): Outcome<PageQuery> {
    return parseBoundary({ schema: z.strictObject({ limit: z.string().regex(/^\d+$/).default('25').transform(Number), cursor: cursor.optional() }).pipe(pageQuerySchema.extend({ cursor: cursor.optional() })),
        input: required.request.query ?? {} });
}

function campaignRow(required: { record: CampaignRecord | NeutralCampaignRecord; deployment?: CampaignDeploymentSummary }): CampaignRow {
    const { record, deployment } = required;
    if ('campaign' in record) {
        const references = deployment?.references.slice(0, 3).join(', ');
        const detail = references ? record.campaign.objective + ' · References: ' + references : record.campaign.objective;
        return { id: record.campaignId, title: record.campaign.name, detail: record.cancelledDeployment && !deployment
            ? 'Sending cancelled. Nothing was sent to the ad platform.' : detail,
            objective: record.campaign.objective, schedule: record.campaign.schedule, dailySpendCap: dailyLimit({ record }),
            status: deployment?.status ?? record.localState ?? 'draft', ...(deployment ? { deploymentOperationId: deployment.operationId } : {}),
            ...adPreview({ ads: record.campaign.ads }) };
    }
    return { id: record.receipt.campaignId, title: record.draft.name, detail: record.draft.objective,
        status: record.observation?.state ?? 'unknown' };
}

/** The list card shows the first ad's image and headline, so a saved campaign reads like the ad it will run. */
function adPreview({ ads }: { ads: NeutralCampaignRecord['campaign']['ads'] }) {
    const thumbnailId = ads.find(ad => ad.creativeId)?.creativeId;
    const headline = ads.find(ad => ad.headline)?.headline;
    return { ...(thumbnailId ? { thumbnailId } : {}), ...(headline ? { headline } : {}) };
}

/** A saved cap wins; an unpaused draft keeps its budget on each target, so show their per-day total (one currency only). */
function dailyLimit({ record }: { record: NeutralCampaignRecord }) {
    if (record.dailySpendCap) return record.dailySpendCap;
    const budgets = record.campaign.targets.flatMap(target => target.dailyBudget ?? []);
    const currency = budgets[0]?.currency;
    // A lifetime budget has no per-day figure; a partial total would read as the whole one.
    if (!currency || budgets.length !== record.campaign.targets.length || budgets.some(budget => budget.currency !== currency)) return null;
    return { currency, minorUnits: budgets.reduce((sum, budget) => sum + budget.minorUnits, 0) };
}

/** Resolve one scoped campaign and attach the same saved evidence used by the campaign list. */
export async function readCampaign(required: { context: CallContext; services: OwnerServices; campaignId: string }, optional?: CallOptions): Promise<Outcome<CampaignDetail | null>> {
    const { context, services, campaignId } = required;
    const legacy = await services.campaigns.get({ context, campaignId }, optional);
    if (!legacy.ok) return legacy;
    if (legacy.value) return { ok: true, value: campaignRow({ record: legacy.value }) };
    const neutral = await services.campaigns.getNeutral({ context, campaignId }, optional);
    if (!neutral.ok) return neutral;
    if (!neutral.value) return { ok: true, value: null };
    const drafts = [{ campaignId, draftOperationId: neutral.value.campaign.operationId }];
    const deployments = await services.campaignDeployments?.({ context, drafts }, optional);
    if (deployments && !deployments.ok) return deployments;
    const deployment = deployments?.value.find(item => item.campaignId === campaignId);
    const record = neutral.value;
    return { ok: true, value: { ...campaignRow({ record, deployment }), revision: record.revision ?? 0,
        missing: missingItems(record), countries: record.campaign.audience.countries, ads: record.campaign.ads,
        targetAccountIds: record.campaign.targets.map(target => target.accountId), localState: record.localState ?? 'draft',
        ...(record.targetCostPerLead ? { targetCostPerLead: record.targetCostPerLead } : {}), ...(record.offer ? { offer: record.offer } : {}),
        ...(deployment ? { vendorReferences: deployment.references } : {}) } };
}

/** One bounded repository page and a scoped lookup of saved deployment evidence. */
async function campaigns(required: OwnerInput): Promise<HttpResponse> {
    const query = pageQuery(required);
    if (!query.ok) return respond({ outcome: query, schema: routes.campaigns.schema });
    return respond({ outcome: await readCampaigns({ ...required, query: query.value }), schema: routes.campaigns.schema });
}

/** Validate cards intact using the existing terminal safety boundary; no changed reviewed values. */
function safeCards(required: { cards: readonly unknown[] }): Outcome<z.infer<typeof routes.approvals.schema>['items']> {
    const items: z.infer<typeof routes.approvals.schema>['items'] = [];
    for (const input of required.cards) {
        const card = readCard({ input });
        if (!card.ok) return card;
        items.push(card.value);
    }
    return { ok: true, value: items };
}

async function approvals(required: OwnerInput): Promise<HttpResponse> {
    const query = pageQuery(required);
    if (!query.ok) return respond({ outcome: query, schema: routes.approvals.schema });
    return respond({ outcome: await readApprovals({ ...required, query: query.value }), schema: routes.approvals.schema });
}

/** Project at most 100 scoped campaign rows and their saved evidence. */
export async function readCampaigns(required: { context: CallContext; services: OwnerServices; query: PageQuery }, optional?: CallOptions): Promise<Outcome<z.infer<typeof routes.campaigns.schema>>> {
    const result = await required.services.campaigns.list({ context: required.context, query: required.query }, optional);
    if (!result.ok) return result;
    const rows = await projectCampaigns({ ...required, records: result.value.items }, optional);
    return rows.ok ? { ok: true, value: { items: rows.value, cursor: result.value.cursor } } : rows;
}

async function projectCampaigns(required: { context: CallContext; services: OwnerServices; records: readonly (CampaignRecord | NeutralCampaignRecord)[] }, optional?: CallOptions): Promise<Outcome<CampaignRow[]>> {
    const drafts = required.records.flatMap(record => 'campaign' in record ? [{ campaignId: record.campaignId, draftOperationId: record.campaign.operationId }] : []);
    const deployments = drafts.length ? await required.services.campaignDeployments?.({ context: required.context, drafts }, optional) : undefined;
    if (deployments && !deployments.ok) return deployments;
    const byId = new Map(deployments?.value.map(deployment => [deployment.campaignId, deployment]));
    return { ok: true, value: required.records.map(record => campaignRow({ record, deployment: 'campaign' in record ? byId.get(record.campaignId) : undefined })) };
}

/** One scoped approval page, rejecting the whole page on an invalid card; forwards cancellation/failures.
 * @complexity O(n) time/space for <=100 bounded cards; one exchange read, no per-item I/O. */
export async function readApprovals(required: { context: CallContext; services: OwnerServices; query: PageQuery }, optional?: CallOptions): Promise<Outcome<z.infer<typeof routes.approvals.schema>>> {
    const result = await required.services.confirmations.list({ context: required.context, query: required.query }, optional);
    if (!result.ok) return result;
    const cards = safeCards({ cards: result.value.items });
    return cards.ok ? { ok: true, value: { items: cards.value, cursor: result.value.cursor } } : cards;
}

async function readRecentCampaigns(required: { context: CallContext; services: OwnerServices; rows: CampaignRow[]; channels: ReadonlyMap<string, string> }): Promise<Outcome<CampaignRow[]>> {
    const records = await required.services.campaigns.recent?.({ context: required.context });
    if (!records) return { ok: true, value: required.rows.slice(0, 5) };
    if (!records.ok) return records;
    const byId = new Map(required.rows.map(row => [row.id, row]));
    const missing = records.value.filter(record => !byId.has(campaignRecordId({ record })));
    if (missing.length) {
        const rows = await projectCampaigns({ ...required, records: missing });
        if (!rows.ok) return rows;
        for (const row of rows.value) byId.set(row.id, row);
    }
    return { ok: true, value: records.value.map(record => recentCampaignRow({ record, row: byId.get(campaignRecordId({ record }))!, channels: required.channels })) };
}

function campaignRecordId({ record }: { record: CampaignRecord | NeutralCampaignRecord }): string {
    return 'campaign' in record ? record.campaignId : record.receipt.campaignId;
}

function recentCampaignRow({ record, row, channels }: { record: CampaignRecord | NeutralCampaignRecord; row: CampaignRow; channels: ReadonlyMap<string, string> }): CampaignRow {
    if ('campaign' in record) return { ...row, detail: record.campaign.objective,
        channelIds: [...new Set(record.campaign.targets.map(target => target.pluginId))] };
    const channel = channels.get(record.draft.connectionId);
    return channel ? { ...row, channelIds: [channel] } : row;
}

/** Local hosting and paused campaign creation are shown in Studio's Developer settings. */
function serverMetric({ connected }: { connected: boolean }) {
    const detail = connected ? 'Connected services can be used. New campaigns are created paused, so nothing spends.' : 'No service connected yet. Ask the assistant to help you connect one.';
    return { label: 'Server', value: 'On this computer', detail };
}

/** SQL-backed campaigns/allowance and the existing process-local pending card exchange. Reads are
 * sequential on the single kernel; this projection does not promise a multi-feature atomic snapshot.
 * @complexity Bounded reads, <=105 campaigns/50 cards/50 activity rows and <=256 KiB presentation data.
 */
export async function readStudioSnapshot(required: { context: CallContext; services: OwnerServices }): Promise<Outcome<z.infer<typeof routes.snapshot.schema>>> {
    const campaigns = await readCampaigns({ ...required, query: { limit: 100 } });
    if (!campaigns.ok) return campaigns;
    const connections = await required.services.integrations?.list({ context: required.context, query: { limit: 100 } });
    const connectionRows = connections?.ok ? connections.value.items : [];
    const channels = new Map(connectionRows.map(row => [row.connectionId, row.pluginId]));
    const recent = await readRecentCampaigns({ ...required, rows: campaigns.value.items, channels });
    if (!recent.ok) return recent;
    const approvals = await readApprovals({ ...required, query: { limit: 50 } });
    if (!approvals.ok) return approvals;
    const allowance = await required.services.safety.getGenerationAllowanceView({ context: required.context });
    if (!allowance.ok) return allowance;
    const activity = await readStudioActivity({ ...required.services, context: required.context });
    if (!activity.ok) return activity;
    const rows = campaigns.value.items;
    const value: z.infer<typeof routes.snapshot.schema> = {
        workspace: required.context.scope.workspaceId, mode: 'connected',
        metrics: [serverMetric({ connected: connectionRows.some(row => row.status === 'saved') })],
        rows: { workspaces: recent.value, creative: [], 'media-library': [], campaigns: rows,
            measure: [], connections: [], plugins: [], activity: activity.value, settings: [] },
        messages: [], cards: approvals.value.items, allowance: allowance.value, contributions: required.services.contributions ?? [],
    };
    if (JSON.stringify(value).length > 262144) return localFailure({ code: 'limit_exceeded', message: 'Studio snapshot exceeds display bound' });
    return { ok: true, value };
}

/** Decode one resource ID once, rejecting URL-normalized dot segments and separators. */
function resourceId(required: { segment: string }): Outcome<string> {
    try { return parseBoundary({ schema: idSchema.refine(value => value !== '.' && value !== '..' && !/[\x00-\x1f/\\]/.test(value)), input: decodeURIComponent(required.segment) }); }
    catch { return localFailure({ code: 'invalid_input', message: 'Invalid resource ID' }); }
}

async function campaign(required: OwnerInput & { id: string }): Promise<HttpResponse> {
    const result = await readCampaign({ ...required, campaignId: required.id });
    if (!result.ok) return respond({ outcome: result, schema: routes.campaign.schema });
    if (!result.value) return { status: 404, body: localFailure({ code: 'forbidden', message: 'Campaign unavailable in scope' }) };
    return respond({ outcome: { ok: true, value: result.value }, schema: routes.campaign.schema });
}

async function approval(required: OwnerInput & { id: string }): Promise<HttpResponse> {
    const result = await required.services.confirmations.get({ context: required.context, cardId: required.id, includeDecision: true });
    if (!result.ok) return respond({ outcome: result, schema: routes.approval.schema });
    if (!result.value) return { status: 404, body: localFailure({ code: 'forbidden', message: 'Card unavailable in scope' }) };
    const response = respond({ outcome: readCard({ input: result.value }), schema: routes.approval.schema });
    if (response.status !== 200) return response;
    const language = await required.services.ownerLanguage?.read({ scope: required.context.scope });
    return { ...response, headers: { ...response.headers, 'Content-Language': language?.ok ? language.value : 'en' } };
}

/** Authentication precedes this lazy body read. The path must agree with the exact response. */
async function answerResponse(required: OwnerInput & { id: string }): Promise<HttpResponse> {
    const approver = required.services.approver;
    if (!approver) return respond({ outcome: localFailure({ code: 'unauthenticated', message: 'Authenticated approver identity required' }), schema: routes.answer.schema });
    const body = await requestBody(required);
    if (!body.ok) return respond({ outcome: body, schema: routes.answer.schema });
    const response = parseBoundary({ schema: approvalResponseSchema, input: body.value });
    if (!response.ok) return respond({ outcome: response, schema: routes.answer.schema });
    if (response.value.cardId !== required.id) return respond({ outcome: localFailure({ code: 'conflict', message: 'Card path differs from response' }), schema: routes.answer.schema });
    const tools = required.services.tools;
    const result = await tools?.card({ context: required.context, operationId: response.value.operationId });
    // A managed lookup still owns the response after its card has been cleared.
    if (result?.ok === false && (result.error.code !== 'forbidden' || result.error.message !== 'Operation unavailable in run scope'))
        return respond({ outcome: result, schema: routes.answer.schema });
    const input = { context: required.context, response: response.value, approver };
    const continued = tools && result?.ok ? await tools.answer(input) : await required.services.confirmations.confirm(input);
    return respond({ outcome: continued.ok ? { ok: true, value: { status: 'recorded' as const } } : continued, schema: routes.answer.schema });
}

/** Authenticated browser ingestion accepts only product/error variants; never server trace claims.
 * @complexity One <=2 KiB event, one bounded buffer append; no recursive capture.
 */
async function captureEvent(required: OwnerInput): Promise<HttpResponse> {
    const body = await requestBody(required);
    const parsed = body.ok ? parseBoundary({ schema: captureEventSchema, input: body.value }) : body;
    if (!parsed.ok) return respond({ outcome: parsed, schema: routes.answer.schema });
    if (parsed.value.kind === 'trace') return respond({ outcome: localFailure({ code: 'invalid_input', message: 'Browser trace events are not accepted' }), schema: routes.answer.schema });
    const outcome = await required.services.recentEvents?.capture({ event: parsed.value }) ?? localFailure<never>({ message: 'Local events unavailable' });
    return respond({ outcome, schema: routes.answer.schema });
}

export function requestBody(required: { request: HttpRequest }): Promise<Outcome<unknown>> {
    return required.request.readBody ? required.request.readBody({}) : Promise.resolve({ ok: true, value: required.request.body });
}

/** Browser driver owner routes live in composition/browser.ts; absent wiring answers 503. */
function browserOwnerRequest(required: OwnerInput): Promise<HttpResponse> | HttpResponse {
    return required.services.handleBrowserRequest?.({ ...required, tools: required.services.tools }) ?? { status: 503, body: localFailure({ message: 'Browser unavailable' }) };
}

/** How far the ad platform confirmed the stop, in this route's words. */
const haltStatuses = { stopped: 'completed', pending: 'pending', partial: 'partial', unknown: 'unknown' } as const;

/** The same halt as `om_halt_account`: the durable local halt, then the stop of each deployed campaign. */
async function halt(required: OwnerInput): Promise<HttpResponse> {
    const body = await requestBody(required);
    if (!body.ok) return respond({ outcome: body, schema: routes.halt.schema });
    const parsed = parseBoundary({ schema: z.strictObject({ accountId: idSchema }), input: body.value });
    if (!parsed.ok) return respond({ outcome: parsed, schema: routes.halt.schema });
    const result = await required.services.safety.halt({ context: required.context, adAccountId: parsed.value.accountId });
    return respond({ outcome: result.ok ? { ok: true, value: { accountId: parsed.value.accountId, status: haltStatuses[result.value.remoteStatus] } } : result, schema: routes.halt.schema });
}

export const resumeInput = z.strictObject({ accountId: idSchema.describe('External ad account ID.'),
    haltEpoch: z.int().positive().describe('Current halt epoch from om_safety_status.') });

async function resume(required: OwnerInput): Promise<HttpResponse> {
    const body = await requestBody(required);
    if (!body.ok) return respond({ outcome: body, schema: routes.resume.schema });
    const parsed = parseBoundary({ schema: resumeInput, input: body.value });
    if (!parsed.ok) return respond({ outcome: parsed, schema: routes.resume.schema });
    const { accountId, haltEpoch } = parsed.value;
    const result = await required.services.safety.resume({ context: required.context, adAccountId: accountId, haltEpoch });
    return respond({ outcome: result, schema: routes.resume.schema });
}

/** Owner acknowledgement uses the existing bound service; identity never comes from the body.
 * @complexity One bounded notice input and one local persistence call; no approval card or retry.
 */
async function acknowledgeAlert(required: OwnerInput): Promise<HttpResponse> {
    const body = await requestBody(required);
    if (!body.ok) return respond({ outcome: body, schema: routes.acknowledgeAlert.schema });
    const parsed = parseBoundary({ schema: z.strictObject({ noticeId: idSchema }), input: body.value });
    if (!parsed.ok) return respond({ outcome: parsed, schema: routes.acknowledgeAlert.schema });
    if (!required.services.alerts) return respond({ outcome: localFailure({ message: 'Alerts unavailable' }), schema: routes.acknowledgeAlert.schema });
    const result = await required.services.alerts.acknowledge({ context: required.context, noticeId: parsed.value.noticeId });
    return respond({ outcome: result.ok ? { ok: true, value: { status: 'acknowledged' as const } } : result, schema: routes.acknowledgeAlert.schema });
}

function languageResponse({ outcome }: { outcome: Outcome<Locale> }): HttpResponse {
    return respond({ outcome: outcome.ok ? { ok: true, value: { locale: outcome.value } } : outcome, schema: workspaceLanguageSchema });
}

async function workspaceLanguage(required: OwnerInput): Promise<HttpResponse> {
    const { request, context: { scope }, services: { ownerLanguage } } = required;
    if (!ownerLanguage) return languageResponse({ outcome: localFailure({ message: 'Workspace language unavailable' }) });
    if (request.method === 'GET') return languageResponse({ outcome: await ownerLanguage.read({ scope }) });
    const body = await requestBody(required);
    const parsed = body.ok ? parseBoundary({ schema: workspaceLanguageSchema, input: body.value }) : body;
    if (!parsed.ok) return languageResponse({ outcome: parsed });
    return languageResponse({ outcome: await ownerLanguage.write({ scope, locale: parsed.value.locale }) });
}

async function usageSharing(required: OwnerInput): Promise<HttpResponse> {
    const { request, services: { usage } } = required;
    const schema = productUsageSettingsSchema;
    if (!usage) return respond({ outcome: localFailure<never>({ message: 'Usage setting unavailable' }), schema });
    if (request.method === 'GET') return respond({ outcome: { ok: true, value: usage.settings({}) }, schema });
    const body = await requestBody(required);
    const parsed = body.ok ? parseBoundary({ schema, input: body.value }) : body;
    return respond({ outcome: parsed.ok ? { ok: true, value: await usage.setSettings(parsed.value) } : parsed, schema });
}

async function databaseBackupSettings(required: OwnerInput): Promise<HttpResponse> {
    const { request, services: { databaseBackup } } = required;
    const schema = databaseBackupViewSchema;
    if (!databaseBackup) return respond({ outcome: localFailure<never>({ message: 'Database backups unavailable' }), schema });
    if (request.method === 'GET') return respond({ outcome: await databaseBackup.read(), schema });
    const body = await requestBody(required);
    const parsed = body.ok ? parseBoundary({ schema: databaseBackupSettingsSchema, input: body.value }) : body;
    return respond({ outcome: parsed.ok ? await databaseBackup.set(parsed.value) : parsed, schema });
}

async function diagnosticRetentionSettings(required: OwnerInput): Promise<HttpResponse> {
    const { request, services: { diagnosticRetention } } = required;
    const schema = diagnosticRetentionViewSchema;
    if (!diagnosticRetention) return respond({ outcome: localFailure<never>({ message: 'Diagnostic cleanup unavailable' }), schema });
    if (request.method === 'GET') return respond({ outcome: await diagnosticRetention.read(), schema });
    const body = await requestBody(required);
    const parsed = body.ok ? parseBoundary({ schema: diagnosticRetentionSettingsSchema, input: body.value }) : body;
    return respond({ outcome: parsed.ok ? await diagnosticRetention.set({ settings: parsed.value }) : parsed, schema });
}

function ownerMediaRequest(required: OwnerInput): Promise<HttpResponse> | HttpResponse {
    const media = required.services.mediaLibrary;
    if (!media) return mediaUnavailable();
    return required.request.method === 'POST' ? uploadOwnerMedia({ ...required, media }) : listOwnerMedia({ ...required, media });
}

function storageRoute(required: OwnerInput): Promise<HttpResponse> | undefined {
    if (!['GET', 'POST'].includes(required.request.method)) return;
    if (required.request.path === databaseBackupPath) return databaseBackupSettings(required);
    if (required.request.path === diagnosticRetentionPath) return diagnosticRetentionSettings(required);
}

/** Route families that own everything under their prefix. */
function prefixRoute(required: OwnerInput): Promise<HttpResponse> | HttpResponse | undefined {
    if (required.request.path.startsWith('/api/frontend-sessions/')) return required.services.ui?.sessions
        ? required.services.ui.sessions.handle(required) : { status: 503, body: localFailure({ message: 'Frontend transport unavailable' }) };
    if (required.request.path === '/api/tools' || required.request.path.startsWith('/api/tools/')) return ownerToolRequest(required);
    if (required.request.path.startsWith('/api/addons/v1/')) return addonOwnerRequest(required);
    const storage = storageRoute(required);
    if (storage) return storage;
    if (required.request.path.startsWith('/api/observability/')) return handleObservabilityRequest(required);
    return undefined;
}

/** Fixed owner route dispatcher. Caller MUST authenticate and derive scope before invocation.
 * Success on answer is recorded only; no route constructs or dispatches vendor dependencies.
 * @example handleOwnerRequest({ request, context: authenticatedOwner, services });
 * @complexity O(path length) routing, fixed route set; each operation has bounded reads/body.
 */
export async function handleOwnerRequest(required: OwnerInput): Promise<HttpResponse> {
    const prefixed = prefixRoute(required);
    if (prefixed) return prefixed;
    switch (required.request.method + ' ' + required.request.path) {
        case 'POST /api/dev/events': return captureEvent(required);
        case 'GET /api/dev/events': return respond({ outcome: required.services.recentEvents
            ? { ok: true, value: required.services.recentEvents.recent({}) } : localFailure({ message: 'Local events unavailable' }), schema: recentEventsSchema });
        case 'GET /api/diagnostics/memory': return respond({ outcome: required.services.memory
            ? { ok: true, value: await required.services.memory.get({ panelOpen: required.request.query?.panel === 'open' }) } : localFailure({ message: 'Memory view unavailable' }), schema: memorySnapshotSchema });
        case 'GET /api/status': return respond({ outcome: { ok: true, value: { ready: true, mode: 'local' as const } }, schema: routes.status.schema });
        case 'GET /api/studio/snapshot': return respond({ outcome: await readStudioSnapshot(required), schema: routes.snapshot.schema });
        case 'GET /api/campaigns': return campaigns(required);
        case 'GET /api/safety/approvals': return approvals(required);
        case 'GET /api/safety/allowance': return respond({ outcome: await required.services.safety.getGenerationAllowanceView({ context: required.context }), schema: routes.allowance.schema });
        case 'POST /api/safety/halt': return halt(required);
        case 'POST /api/safety/resume': return resume(required);
        case 'POST /api/alerts/acknowledge': return acknowledgeAlert(required);
        case 'POST /api/attachments': return uploadAttachment(required);
        case 'DELETE /api/attachments': return rollbackAttachments(required);
        case 'POST /api/media/upload':
        case 'GET /api/media': return ownerMediaRequest(required);
        case 'POST /api/runs': return startRun(required);
        case 'GET /api/conversations': return conversationList(required);
        case 'POST /api/conversations': return conversationCreate(required);
        case 'GET /api/assistant/cli-launches': return cliLaunches(required);
        case 'GET ' + workspaceLanguagePath:
        case 'POST ' + workspaceLanguagePath: return workspaceLanguage(required);
        case 'GET /api/workspace/usage-sharing':
        case 'POST /api/workspace/usage-sharing': return usageSharing(required);
        case 'POST /api/audience/emails': return handleAudienceEmails(required);
        case 'GET /api/assistant/helper': return assistantHelper(required);
        case 'GET /api/assistant/settings': return assistantSettings(required);
        case 'POST /api/assistant/settings': return assistantSettingsWrite(required);
        case 'POST /api/leads/stage': return setLeadStage(required);
        default: return resourceRequest(required);
    }
}

/** Generic catalog transport; owner authentication is supplied before parsing or invocation. */
async function ownerToolRequest(required: OwnerInput): Promise<HttpResponse> {
    const tools = required.services.tools;
    if (!tools) return { status: 503, body: localFailure({ message: 'OM tool catalog unavailable' }) };
    if (matchesRoute({ request: required.request, route: 'GET /api/tools' })) return ownerToolList({ ...required, tools });
    if (matchesRoute({ request: required.request, route: 'POST /api/tools/call' })) return ownerToolCall({ ...required, tools });
    return ownerToolResource({ ...required, tools });
}
/** Direct catalog calls and surface-button calls share one dispatcher. */
async function ownerToolCall(required: OwnerInput & { tools: OmTools }): Promise<HttpResponse> {
    const body = await requestBody(required);
    if (body.ok && typeof body.value === 'object' && body.value !== null && 'call' in body.value)
        return surfaceToolCall({ ...required, body: body.value });
    const parsed = body.ok ? parseBoundary({ schema: toolCallSchema, input: body.value }) : body;
    if (!parsed.ok) return { status: 400, body: parsed };
    return respond({ outcome: await required.tools.dispatch({ context: required.context, call: parsed.value, signal: required.request.signal, authenticatedOwner: required.authenticatedOwner }), schema: toolResultSchema });
}
/** Surface buttons reuse the catalog and its one policy, with server-derived run ownership. */
async function surfaceToolCall(required: OwnerInput & { tools: OmTools; body: unknown }): Promise<HttpResponse> {
    const parsed = parseBoundary({ schema: z.strictObject({ call: toolCallSchema, runId: idSchema, frontendSessionId: idSchema, watchToken: z.string().min(1).max(8192).optional() }), input: required.body });
    if (!parsed.ok) return { status: 400, body: parsed };
    const context = required.services.ui?.sessions?.actionContext({ context: required.context, ...parsed.value });
    if (!context) return { status: 503, body: localFailure({ message: 'Frontend action transport unavailable' }) };
    if (!context.ok) return respond({ outcome: context, schema: toolResultSchema });
    const input = { context: context.value, call: parsed.value.call, signal: required.request.signal, authenticatedOwner: required.authenticatedOwner };
    const result = parsed.value.watchToken === undefined ? await required.tools.dispatch(input) : await required.tools.resumeWatch?.(input);
    return respond({ outcome: result ?? localFailure({ message: 'Watch continuation unavailable' }), schema: toolResultSchema });
}
async function ownerToolList(required: OwnerInput & { tools: OmTools }): Promise<HttpResponse> {
    const parsed = parseBoundary({ schema: z.strictObject({ query: z.string().max(1024).optional(), limit: z.string().regex(/^\d{1,3}$/).default('25').transform(Number), cursor: z.string().optional() }).pipe(toolSearchSchema), input: required.request.query ?? {} });
    if (!parsed.ok) return { status: 400, body: parsed };
    return respond({ outcome: await required.tools.list({ context: required.context, ...parsed.value }), schema: toolPageSchema });
}
async function ownerToolResource(required: OwnerInput & { tools: OmTools }): Promise<HttpResponse> {
    const match = /^\/api\/tools\/(describe|operations)\/([^/]+)$/.exec(required.request.path);
    if (!match || required.request.method !== 'GET') return { status: 404, body: localFailure({ code: 'invalid_input', message: 'Tool route unavailable' }) };
    const id = resourceId({ segment: match[2] });
    if (!id.ok) return { status: 400, body: id };
    switch (required.request.method + ' /api/tools/' + match[1] + '/:id') {
        case 'GET /api/tools/describe/:id': return respond({ outcome: await required.tools.describe({ context: required.context, name: id.value }), schema: toolDescriptorSchema });
        case 'GET /api/tools/operations/:id': return respond({ outcome: await required.tools.operation({ context: required.context, operationId: id.value }), schema: toolOperationSchema });
        default: return { status: 404, body: localFailure({ code: 'invalid_input', message: 'Tool route unavailable' }) };
    }
}

/** Keep resource matching separate from the fixed route dispatcher to bound branch complexity. */
async function resourceRequest(required: OwnerInput): Promise<HttpResponse> {
    if (/^\/api\/runs\/[^/]+\/surfaces$/.test(required.request.path)) return surfaceAcknowledgement(required);
    if (required.request.path.startsWith('/api/runs/')) return runRequest(required);
    if (required.request.path.startsWith('/api/media/')) return required.services.mediaLibrary ? ownerMediaResource({ ...required, media: required.services.mediaLibrary, tools: required.services.tools, ids: required.services.ui?.runtime.ids }) : mediaUnavailable();
    if (required.request.path.startsWith('/api/conversations/')) return conversationRead(required);
    if (required.request.path.startsWith('/api/browser/')) return browserOwnerRequest(required);
    const match = /^\/api\/(campaigns|safety\/approvals)\/([^/]+)(\/answer)?$/.exec(required.request.path);
    if (!match) return { status: 503, body: localFailure({ message: 'Owner operation unavailable in local sandbox' }) };
    const id = resourceId({ segment: match[2] });
    if (!id.ok) return { status: 400, body: id };
    switch (required.request.method + ' /api/' + match[1] + '/:id' + (match[3] ?? '')) {
        case 'GET /api/campaigns/:id': return campaign({ ...required, id: id.value });
        case 'GET /api/safety/approvals/:id': return approval({ ...required, id: id.value });
        case 'POST /api/safety/approvals/:id/answer': return answerResponse({ ...required, id: id.value });
        default: return { status: 405, body: localFailure({ code: 'invalid_input', message: 'Method unavailable for owner resource' }) };
    }
}

function mediaUnavailable(): HttpResponse { return { status: 503, body: localFailure({ message: 'Media unavailable on this server' }) }; }

/** Owner authentication precedes this lazy raw read. File format admission ignores Content-Type.
 * @complexity One bounded upload, no retry; a refused upload keeps the media service's real cause.
 */
async function uploadAttachment(required: OwnerInput): Promise<HttpResponse> {
    const query = parseBoundary({ schema: z.strictObject({ name: chatAttachmentSchema.shape.name, batch: idSchema.optional(),
        kind: z.enum(['document', 'files']).optional() }), input: required.request.query ?? {} });
    if (!query.ok) return respond({ outcome: localFailure({ code: 'invalid_input', message: 'Invalid attachment.' }), schema: chatAttachmentSchema });
    if (!required.services.media || !required.request.readRawBody) return respond({ outcome: localFailure({ message: 'Image upload unavailable' }), schema: chatAttachmentSchema });
    const kind = query.value.kind === 'files' ? 'files' : chatUploadKind(query.value);
    const bytes = await required.request.readRawBody({});
    if (!bytes.ok) {
        if (query.value.batch) await required.services.media.rollbackAttachments?.({ context: required.context, batchId: query.value.batch });
        return respond({ outcome: bytes, schema: chatAttachmentSchema });
    }
    if (kind === 'zip' || kind === 'files') return uploadPackageAttachment({ ...required, ...query.value, bytes: bytes.value, kind });
    const input = { context: required.context, bytes: bytes.value, filename: query.value.name, contentTypes: ['image/png', 'image/jpeg', 'image/webp'] };
    const options = { signal: required.request.signal };
    const provisional = query.value.batch !== undefined || kind === 'document';
    const upload = provisional ? required.services.media.uploadAttachment?.({ ...input, kind, batchId: query.value.batch }, options)
        : required.services.media.uploadImage(input, options);
    return Promise.resolve(upload).then(asset => {
        if (!asset) return respond({ outcome: localFailure({ message: kind === 'document' ? 'Document upload unavailable' : 'Image upload unavailable' }), schema: chatAttachmentSchema });
        if (!asset.ok) return respond({ outcome: localFailure({ code: asset.error.code, message: asset.error.message }), schema: chatAttachmentSchema });
        return respond({ outcome: { ok: true, value: { path: asset.value.record.id, name: asset.value.record.originalFilename ?? query.value.name,
            kind: kind === 'document' ? 'file' as const : 'image' as const, size: bytes.value.length } }, schema: chatAttachmentSchema });
    });
}

async function uploadPackageAttachment(required: OwnerInput & { name: string; batch?: string; bytes: Uint8Array; kind: 'zip' | 'files' }): Promise<HttpResponse> {
    const outcome = await required.services.media?.uploadPackage?.({ context: required.context, kind: required.kind, bytes: required.bytes,
        name: required.name, batchId: required.batch, signal: required.request.signal });
    if (!outcome?.ok) return respond({ outcome: outcome ?? localFailure({ message: 'Package upload unavailable' }), schema: chatAttachmentSchema });
    return respond({ outcome: { ok: true, value: { ...outcome.value, kind: 'file' } }, schema: chatAttachmentSchema });
}

/** Validate Jini's cleanup envelope and roll back the full batch, including responses lost in transit. */
async function rollbackAttachments(required: OwnerInput): Promise<HttpResponse> {
    const schema = z.strictObject({ batchId: idSchema, paths: z.array(idSchema).max(chatMaxAttachments) });
    const result = z.strictObject({ rolledBack: z.literal(true) });
    const body = await requestBody(required);
    if (!body.ok) return respond({ outcome: body, schema: result });
    const parsed = parseBoundary({ schema, input: body.value });
    if (!parsed.ok) return respond({ outcome: parsed, schema: result });
    const cleanup = await required.services.media?.rollbackAttachments?.({ context: required.context, batchId: parsed.value.batchId });
    return respond({ outcome: cleanup?.ok ? { ok: true, value: { rolledBack: true } } : cleanup ?? localFailure({ message: 'Attachment rollback unavailable' }), schema: result });
}

/** Owner prompts are bounded plain text; the server creates all IDs, scope and grants. */
async function startRun(required: OwnerInput): Promise<HttpResponse> {
    if (!required.services.runs) return respond({ outcome: localFailure({ message: 'Sandbox agent unavailable' }), schema: routes.ask.schema });
    const body = await requestBody(required);
    if (!body.ok) return respond({ outcome: body, schema: routes.ask.schema });
    const parsed = assistantRunRequestSchema.safeParse(body.value);
    if (!parsed.success) return respond({ outcome: localFailure({ code: 'invalid_input',
        message: assistantRunRequestError({ error: parsed.error }) }), schema: routes.ask.schema });
    const { prompt, typed, ...options } = parsed.data;
    return respond({ outcome: await required.services.runs.start({ context: required.context, prompt: guardPrompt({ text: prompt }) },
        { ...options, ...(typed ? { typed: guardPrompt({ text: typed }) } : {}), authenticatedOwner: required.authenticatedOwner }), schema: routes.ask.schema });
}

function guardPrompt(required: { text: string }): string {
    return guardUserText({ text: required.text }, { redactUserText: (text, options) => redactKeepingSafeIds({ text: text.text, redact: redactUserText }, options) });
}

/** Polling uses the shared CLI read model. The fixed sandbox requests no navigation, so
 * navigation acknowledgements are denied rather than fabricating browser completion.
 */
async function runRequest(required: OwnerInput): Promise<HttpResponse> {
    const match = /^\/api\/runs\/([^/]+)\/(events|cancel|navigation)$/.exec(required.request.path);
    if (!match || !required.services.runs) return { status: 503, body: localFailure({ message: 'Sandbox run operation unavailable' }) };
    const id = resourceId({ segment: match[1] });
    if (!id.ok) return { status: 400, body: id };
    const input = { context: required.context, runId: id.value };
    switch (required.request.method + ' /api/runs/:id/' + match[2]) {
        case 'GET /api/runs/:id/events': return pollRun({ ...required, runs: required.services.runs, ...input });
        case 'POST /api/runs/:id/cancel': return cancelRun({ ...required, runs: required.services.runs, ...input });
        case 'POST /api/runs/:id/navigation': return { status: 403, rule: 'sandbox_navigation', body: localFailure({ code: 'forbidden', message: 'Sandbox runtime requests no navigation' }) };
        default: return { status: 403, body: localFailure({ code: 'forbidden', message: 'Sandbox runtime requests no navigation' }) };
    }
}

async function pollRun(required: OwnerInput & { runs: OwnerRunPort; runId: string }): Promise<HttpResponse> {
    const query = parseBoundary({ schema: z.strictObject({ after: z.string().regex(/^\d{1,16}$/).default('0').transform(Number).pipe(z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)) }), input: required.request.query ?? {} });
    if (!query.ok) return respond({ outcome: query, schema: routes.runEvents.schema });
    const page = await required.runs.events({ context: required.context, runId: required.runId, after: query.value.after });
    const outcome = page.ok ? { ok: true as const, value: { ...page.value, events: page.value.events.map(event => helperEventForChat({ event })) } } : page;
    return respond({ outcome, schema: routes.runEvents.schema });
}

async function cancelRun(required: OwnerInput & { runs: OwnerRunPort; runId: string }): Promise<HttpResponse> {
    const body = await requestBody(required);
    if (!body.ok) return respond({ outcome: body, schema: routes.cancelRun.schema });
    const empty = parseBoundary({ schema: z.strictObject({}), input: body.value });
    if (!empty.ok) return respond({ outcome: empty, schema: routes.cancelRun.schema });
    return respond({ outcome: await required.runs.cancel({ context: required.context, runId: required.runId }), schema: routes.cancelRun.schema });
}

/** Owner conversation/settings surfaces reuse I-0 schemas and Jini's bounded owner store. */
async function conversationList(required: OwnerInput): Promise<HttpResponse> {
 const raw = required.request.query ?? {};
 const parsed = parseBoundary({ schema: z.strictObject({ limit: z.coerce.number().int().min(1).max(100).default(25), cursor: conversationCursorSchema.optional(), query: z.string().trim().max(200).optional(), disposition: conversationDispositionSchema.optional() }), input: raw });
 const query = parsed;
 if (!query.ok) return respond({ outcome: query, schema: routes.conversations.schema });
 const outcome = required.services.conversations ? await required.services.conversations.list({ context: required.context, query: query.value }) : localFailure({ message: 'Conversation storage unavailable' });
 return respond({ outcome, schema: routes.conversations.schema });
}
/** A chat split from another one starts with the earlier excerpts; a plain new chat sends nothing. */
const newConversationSchema = z.strictObject({ seed: conversationSeedSchema.optional() });
async function conversationCreate(required: OwnerInput): Promise<HttpResponse> {
 const body = await requestBody(required);
 const parsed = body.ok ? parseBoundary({ schema: newConversationSchema, input: body.value }) : body;
 if (!parsed.ok) return respond({ outcome: parsed, schema: routes.createConversation.schema });
 const outcome = required.services.conversations ? await required.services.conversations.create({ context: required.context, seed: parsed.value.seed }) : localFailure({ message: 'Conversation storage unavailable' });
 return respond({ outcome, schema: routes.createConversation.schema });
}
async function conversationRead(required: OwnerInput): Promise<HttpResponse> {
 if (matchesRoute({ request: required.request, route: 'POST /api/conversations/:id/rename' }, { path: /^\/api\/conversations\/[^/]+\/rename$/ })) return conversationRename(required);
 if (matchesRoute({ request: required.request, route: 'POST /api/conversations/:id/move' }, { path: /^\/api\/conversations\/[^/]+\/move$/ })) return conversationMove(required);
 if (matchesRoute({ request: required.request, route: 'DELETE /api/conversations/:id' }, { path: /^\/api\/conversations\// })) return conversationDelete(required);
 if (!matchesRoute({ request: required.request, route: 'GET /api/conversations/:id' }, { path: /^\/api\/conversations\// })) return { status: 405, body: localFailure({ code: 'invalid_input', message: 'Method unavailable' }) };
 const match = /^\/api\/conversations\/([^/]+)$/.exec(required.request.path);
 if (!match) return { status: 404, body: localFailure({ code: 'forbidden', message: 'Conversation unavailable' }) };
 const id = resourceId({ segment: match[1] }); const query = pageQuery(required, { cursor: conversationCursorSchema });
 if (!id.ok) return respond({ outcome: id, schema: routes.conversation.schema });
 if (!query.ok) return respond({ outcome: query, schema: routes.conversation.schema });
 return conversationPage(required, { conversationId: id.value, query: query.value });
}

/** Studio reads at most 256 KiB. Ask the store for a shorter page when long
 * replies exceed that budget so its cursor still points at the next message.
 * Each retry at least halves the requested count, down to one intact message. */
async function conversationPage({ context, services }: OwnerInput, { conversationId, query }: { conversationId: string; query: PageQuery }): Promise<HttpResponse> {
 const schema = routes.conversation.schema;
 if (!services.conversations) return respond({ outcome: localFailure({ message: 'Conversation storage unavailable' }), schema });
 let limit = query.limit;
 for (;;) {
  const outcome = await services.conversations.read({ context, conversationId, query: { ...query, limit } });
  const response = respond({ outcome, schema });
  if (!outcome.ok || limit === 1 || Buffer.byteLength(JSON.stringify(response.body)) <= 256 * 1024) return response;
  limit = Math.max(1, Math.floor(Math.min(limit, outcome.value.messages.length) / 2));
 }
}
/** Keep the owner projection out of catalog responses and persisted tool receipts. */
export async function handleAudienceEmails(required: OwnerInput): Promise<HttpResponse> {
    const body = await requestBody(required);
    const query = body.ok ? parseBoundary({ schema: audienceEmailQuerySchema, input: body.value }) : body;
    const outcome = query.ok
        ? await required.services.audienceEmails?.({ context: required.context, subjectIds: query.value.subjectIds }, { signal: required.request.signal })
            ?? localFailure({ message: 'Contact email addresses unavailable' })
        : query;
    const response = respond({ outcome, schema: audienceEmailsSchema });
    return { ...response, headers: { ...response.headers, 'cache-control': 'private, no-store' } };
}

function assistantHelper({ services }: OwnerInput): HttpResponse {
    const outcome = services.assistantHelper
        ? { ok: true as const, value: { state: services.assistantHelper.state({}) } }
        : localFailure({ message: 'Assistant helper status unavailable.' });
    const response = respond({ outcome, schema: routes.assistantHelper.schema });
    return { ...response, headers: { ...response.headers, 'cache-control': 'private, no-store' } };
}

async function assistantSettings(required: OwnerInput): Promise<HttpResponse> {
 const query = parseBoundary({ schema: z.strictObject({ refresh: z.enum(['true', 'false']).optional(), prefer: idSchema.optional() }), input: required.request.query ?? {} });
 if (!query.ok) return respond({ outcome: query, schema: routes.assistantSettings.schema });
 const outcome = required.services.conversations ? await required.services.conversations.settings({ context: required.context, refresh: query.value.refresh === 'true', prefer: query.value.prefer }) : localFailure({ message: 'Assistant settings unavailable' });
 return respond({ outcome, schema: routes.assistantSettings.schema });
}
async function assistantSettingsWrite(required: OwnerInput): Promise<HttpResponse> {
 const query = parseBoundary({ schema: z.strictObject({ ifUnset: z.literal('true').optional() }), input: required.request.query ?? {} });
 if (!query.ok) return respond({ outcome: query, schema: routes.setAssistantSettings.schema });
 const body = await requestBody(required);
 const parsed = body.ok ? parseBoundary({ schema: assistantSettingsSchema, input: body.value }) : body;
 if (!parsed.ok) return respond({ outcome: parsed, schema: routes.setAssistantSettings.schema });
 const outcome = required.services.conversations ? await required.services.conversations.setSettings({ context: required.context, settings: parsed.value, ifUnset: query.value.ifUnset === 'true' }) : localFailure({ message: 'Assistant settings unavailable' });
 return respond({ outcome, schema: routes.setAssistantSettings.schema });
}

/** Owner UI changes apply directly; the existing service enforces scoped revision CAS/history.
 * One bounded body parse and one service call; missing composition returns unavailable. */
async function setLeadStage(required: OwnerInput): Promise<HttpResponse> {
    const body = await requestBody(required);
    const parsed = body.ok ? parseBoundary({ schema: leadStageInputSchema.omit({ context: true }), input: body.value }) : body;
    if (!parsed.ok) return respond({ outcome: parsed, schema: routes.setLeadStage.schema });
    const outcome = required.services.leads ? await required.services.leads.setStage({ context: required.context, ...parsed.value }, { signal: required.request.signal })
        : localFailure({ message: 'Lead inbox unavailable' });
    return respond({ outcome, schema: routes.setLeadStage.schema });
}

/** Authenticated add-on management uses D1/D2's owner boundaries and existing services. */
async function addonOwnerRequest(required: OwnerInput): Promise<HttpResponse> {
    if (required.request.path.startsWith('/api/addons/v1/integrations') && required.services.integrations) {
        return handleIntegrationRequest({ ...required, integrations: required.services.integrations });
    }
    if (required.request.path === '/api/addons/v1/chart-providers' || required.request.path.startsWith('/api/addons/v1/chart-assets/')) {
        return required.services.handleChartRequest?.(required) ?? { status: 503, body: localFailure({ message: 'Chart providers unavailable' }) };
    }
    if (required.request.path === '/api/addons/v1/calendar-page' || required.request.path.startsWith('/api/addons/v1/calendar-assets/')) {
        return required.services.handleCalendarRequest?.(required) ?? { status: 503, body: localFailure({ message: 'The Calendar plugin is not installed on this server' }) };
    }
    if (/^\/api\/addons\/v1\/scheduler-(?:page$|assets\/)/.test(required.request.path)) {
        return required.services.handleSchedulerRequest?.(required) ?? { status: 503, body: localFailure({ message: 'The Scheduler plugin is not installed on this server' }) };
    }
    if (/^\/api\/addons\/v1\/office-(?:page$|command$|assets\/)/.test(required.request.path)) {
        return required.services.handleOfficeRequest?.(required) ?? { status: 503, body: localFailure({ message: 'The Office plugin is not installed on this server' }) };
    }
    if (required.services.addons) return handleAddonRequest({ ...required, addons: required.services.addons, tools: required.services.tools });
    return { status: 503, body: localFailure({ message: 'Add-ons unavailable on this server' }) };
}

/** Browser evidence is authenticated by owner ingress; transport rechecks session/run/invocation.
 * No acknowledgement route dispatches a business effect or grants authority.
 */
async function surfaceAcknowledgement(required: OwnerInput): Promise<HttpResponse> {
    if (!matchesRoute({ request: required.request, route: 'POST /api/runs/:id/surfaces' }, { path: /^\/api\/runs\/[^/]+\/surfaces$/ }) || !required.services.ui?.frontend)
        return { status: 503, body: localFailure({ message: 'Frontend surface transport unavailable' }) };
    const body = await requestBody(required);
    const parsed = body.ok ? parseBoundary({ schema: surfaceAcknowledgementSchema, input: body.value }) : body;
    if (!parsed.ok) return { status: 400, body: parsed };
    if (required.request.path !== '/api/runs/' + encodeURIComponent(parsed.value.runId) + '/surfaces')
        return { status: 400, body: localFailure({ code: 'invalid_input', message: 'Surface acknowledgement run mismatch' }) };
    const result = await required.services.ui.frontend.acknowledge({ context: required.context, result: parsed.value });
    return respond({ outcome: result.ok ? { ok: true, value: { status: 'recorded' as const } } : result,
        schema: z.strictObject({ status: z.literal('recorded') }) });
}

/** Owner-only safe launch evidence; native credentials and configuration never enter this route. */
async function cliLaunches(required: OwnerInput): Promise<HttpResponse> {
 const outcome = await required.services.conversations?.cliLaunches?.({ context: required.context }) ?? localFailure({ message: 'CLI launch evidence unavailable.' });
 return respond({ outcome, schema: routes.cliLaunches.schema });
}

async function conversationRename(required: OwnerInput): Promise<HttpResponse> {
 const id = resourceId({ segment: required.request.path.split('/')[3] ?? '' });
 const body = await requestBody(required);
 const parsed = body.ok ? parseBoundary({ schema: z.strictObject({ title: z.string().trim().min(1).max(200) }), input: body.value }) : body;
 if (!id.ok) return respond({ outcome: id, schema: routes.renameConversation.schema });
 if (!parsed.ok) return respond({ outcome: parsed, schema: routes.renameConversation.schema });
 const outcome = await required.services.conversations?.rename({ context: required.context, conversationId: id.value, title: parsed.value.title }) ?? localFailure({ message: 'Conversation storage unavailable' });
 return respond({ outcome, schema: routes.renameConversation.schema });
}
async function conversationMove(required: OwnerInput): Promise<HttpResponse> {
 const match = /^\/api\/conversations\/([^/]+)\/move$/.exec(required.request.path);
 const conversationId = resourceId({ segment: match?.[1] ?? '' });
 const body = await requestBody(required);
 const parsed = body.ok ? parseBoundary({ schema: conversationMoveSchema.omit({ conversationId: true }), input: body.value }) : body;
 if (!conversationId.ok) return respond({ outcome: conversationId, schema: routes.moveConversation.schema });
 if (!parsed.ok) return respond({ outcome: parsed, schema: routes.moveConversation.schema });
 const outcome = await required.services.conversations?.move?.({ context: required.context, conversationId: conversationId.value, ...parsed.value })
   ?? localFailure({ message: 'Conversation storage unavailable' });
 return respond({ outcome, schema: routes.moveConversation.schema });
}
async function conversationDelete(required: OwnerInput): Promise<HttpResponse> {
 const match = /^\/api\/conversations\/([^/]+)$/.exec(required.request.path);
 const id = resourceId({ segment: match?.[1] ?? '' });
 if (!id.ok) return respond({ outcome: id, schema: routes.deleteConversation.schema });
 const outcome = await required.services.conversations?.delete({ context: required.context, conversationId: id.value }) ?? localFailure({ message: 'Conversation storage unavailable' });
 return respond({ outcome, schema: routes.deleteConversation.schema });
}
