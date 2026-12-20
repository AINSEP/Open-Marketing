/** Host binding for federated generation tools that a host overlay prices in provider units.
 * Vendor-neutral: overlay hints name the no-submit price flag, the job id/status paths and the media
 * credit. One exact spend card carries the quote; the approved call submits once, polls, then saves to Media.
 */
import { z } from 'zod';
import { isLoopbackHostname } from '@jini-ai/core/net';
import { type CallContext, type ClockPort, type GenerationCostQuote, type IdPort, type ObserverPort, type Outcome } from '@open-marketing/contracts';
import type { ExternalToolResult } from '@open-marketing/federation';
import type { MediaLibrary } from '@open-marketing/media-library';
import { createMemoryAccountDispatchLock, createSafetyService, digestArguments } from '@open-marketing/safety';
import type { ConfirmationExchangePort, EffectRequest, SafetyAuditPort, SafetyRepoPort, SafetyService, VerifiedEffectResolverPort } from '@open-marketing/safety';
import type { OmToolDefinition } from '../om-tool-types.js';
import { mediaItem } from '../inbound/media.js';
import { localFailure } from './local-auth.js';
import { imageSize } from './image-size.js';
import type { ToolGeneration } from './addon-generation-hint.js';

type Review = { reviewTitle: string; reviewFacts: { label: string; value: string }[] };
type Entry = { scope: string; operationId: string; minorUnits: number; expiresAt: number; review: Review; request?: EffectRequest };
/** Short-lived quotes keyed by scoped operation; a restart drops them and asks for a fresh card. */
export interface GenerationLedger {
  put(required: { context: CallContext; entry: Omit<Entry, 'scope'> }): void;
  get(required: { context: CallContext; operationId: string }): Entry | undefined;
}
export interface FederationGenerationHost {
  readonly safety: SafetyService;
  readonly ledger: GenerationLedger;
  readonly clock: ClockPort;
  readonly media: Pick<MediaLibrary, 'importAsset' | 'updateDetails' | 'readImage'>;
  wait(required: { ms: number; signal?: AbortSignal }): Promise<void>;
}
export type RemoteCall = (required: { context: CallContext; tool: string; operationId: string; arguments: Record<string, unknown>; signal?: AbortSignal }) => Promise<Outcome<ExternalToolResult>>;
type CallInput = { operationId: string; arguments: Record<string, unknown> };
type Binding = { definition: OmToolDefinition; hint: ToolGeneration; host: FederationGenerationHost; call: RemoteCall; pluginId: string; toolName: string; localGenerator?: boolean;
  admit(required: { context: CallContext; input: unknown }): Outcome<CallInput>;
  once(required: { context: CallContext; input: CallInput; execute(): Promise<Outcome<unknown>> }): Promise<Outcome<unknown>> };

/** Bounded ledger: <=100 live quotes, expired entries pruned on write. @complexity O(n), n <=100. */
export function createGenerationLedger(required: { clock: ClockPort }): GenerationLedger {
  const entries = new Map<string, Entry>();
  const scoped = ({ context, operationId }: { context: CallContext; operationId: string }) => JSON.stringify([context.scope.ownerId, context.scope.workspaceId, operationId]);
  return {
    put({ context, entry }) {
      const now = required.clock.now({});
      for (const [id, item] of entries) if (item.expiresAt <= now) entries.delete(id);
      if (entries.size >= 100) entries.delete(entries.keys().next().value!);
      entries.set(scoped({ context, operationId: entry.operationId }), { ...entry, scope: scoped({ context, operationId: entry.operationId }) });
    },
    get(input) { return entries.get(scoped(input)); },
  };
}

/** One safety service whose resolver only trusts requests this host priced and bound.
 * @example createFederationGenerationHost({ safetyRepo, confirmations, clock, ids, audit, media, observer })
 * @complexity O(1) construction. */
export function createFederationGenerationHost(required: { safetyRepo: SafetyRepoPort; confirmations: ConfirmationExchangePort; clock: ClockPort; ids: IdPort;
  audit: SafetyAuditPort; media: FederationGenerationHost['media']; observer: ObserverPort }, optional?: { wait?: FederationGenerationHost['wait'] }): FederationGenerationHost {
  const ledger = createGenerationLedger(required);
  const safety = createSafetyService({ repo: required.safetyRepo, confirmations: required.confirmations, clock: required.clock, ids: required.ids, audit: required.audit,
    effects: ledgerResolver({ ledger, clock: required.clock }), accountLocks: createMemoryAccountDispatchLock({ ids: required.ids }),
    policy: { async assess({ envelope }) { return { ok: true, value: { allowed: envelope.accountId === null && envelope.effects.includes('generation')
      && envelope.effects.every(effect => effect === 'write' || effect === 'generation') } }; } },
    platformLimits: { async get() { return localFailure({ code: 'forbidden', message: 'Federated generation has no ad platform authority' }); } },
  }, { observer: required.observer });
  return { safety, ledger, clock: required.clock, media: required.media, wait: optional?.wait ?? delay };
}

function delay(required: { ms: number; signal?: AbortSignal }): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, required.ms);
    required.signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}

function ledgerResolver(required: { ledger: GenerationLedger; clock: ClockPort }): VerifiedEffectResolverPort {
  return {
    async resolve({ context, request }) {
      const bound = required.ledger.get({ context, operationId: request.envelope.operationId })?.request;
      return bound && digest({ value: bound }) === digest({ value: request }) ? { ok: true, value: bound.envelope } : refused({ message: 'Generation request differs from its priced review' });
    },
    async verifyGenerationQuote({ context, request, quote }) {
      const bound = required.ledger.get({ context, operationId: request.operationId })?.request?.generation;
      if (!bound || digest({ value: bound.request }) !== digest({ value: request }) || digest({ value: bound.quote }) !== digest({ value: quote })) return refused({ message: 'Generation quote differs from its priced review' });
      return quote.expiresAt > required.clock.now({}) ? { ok: true, value: undefined } : localFailure({ code: 'expired', message: 'Generation quote expired. Ask again for a fresh price.' });
    },
    async verifyHaltStop() { return refused({ message: 'Typed remote stop is not bound' }); },
  };
}

const callDirectly = 'OM: call this tool once, directly, with the full params and count 1. OM gets the price itself and shows the owner '
  + 'one approval card, and each approval pays for one run. Do not call a separate cost-estimate tool first and do not pass a quote reference.';
const showAfterApproval = 'After the owner approves, the result carries contentUrl, width and height of the image saved in Media. '
  + 'Show it in the chat with assistant_render_ui as an Image component whose url is contentUrl.';

/** Add the priced review, verified effect and one-submit invocation to a discovered generation tool.
 * @complexity O(1) per call plus bounded remote calls. */
export function withGeneration(required: Binding): OmToolDefinition {
  const { definition, host } = required;
  return { ...definition, exactApproval: true, safety: host.safety, unavailableReason: undefined, description: [definition.description, callDirectly, showAfterApproval].join(' '),
    prepareReview: input => priceReview({ ...required, ...input }),
    async prepareEffect({ context, call }) { return effectRequest({ ...required, context, call }); },
    async invoke(input) {
      const admitted = required.admit(input);
      if (!admitted.ok) return admitted;
      const { permit } = input;
      if (!permit || !input.authorization || permit.operationId !== admitted.value.operationId || permit.expiresAt <= host.clock.now({}))
        return refused({ message: 'Generation needs its approved spend permit' });
      const run = { ...required, context: input.context, input: admitted.value, signal: input.signal, reservationId: permit.reservationId };
      return required.once({ context: input.context, input: admitted.value, execute: () => generate(run) });
    } };
}

/** Ask the provider for the price without submitting, then remember it for the exact card. */
async function priceReview(required: Binding & { context: CallContext; input: unknown; signal?: AbortSignal }): Promise<Outcome<Record<string, unknown>>> {
  const admitted = required.admit(required);
  if (!admitted.ok) return admitted;
  const { hint, host } = required;
  const args = admitted.value.arguments;
  const priced = await required.call({ context: required.context, tool: hint.quote.tool ?? required.toolName, operationId: admitted.value.operationId + ':quote', signal: required.signal,
    arguments: quoteArguments({ args, hint }) });
  const amount = priced.ok ? quotedAmount({ result: priced.value, hint }) : undefined;
  if (amount === undefined) return localFailure({ code: 'unavailable', message: 'The provider did not return a price. Nothing was generated or charged.' });
  const minorUnits = Math.ceil(amount * 10 ** hint.quote.unit.digits - 1e-9);
  const review = { reviewTitle: hint.title, reviewFacts: [{ label: 'Cost', value: `${amount} ${hint.quote.unit.label}` },
    ...hint.facts.flatMap(fact => factValue({ args, fact }))] };
  host.ledger.put({ context: required.context, entry: { operationId: admitted.value.operationId, minorUnits, review,
    expiresAt: host.clock.now({}) + hint.quote.ttlSeconds * 1000 } });
  return { ok: true, value: review };
}

/** The quote prices the same pinned request the submit sends; a flag variant adds the no-submit switch. */
function quoteArguments(required: { args: Record<string, unknown>; hint: ToolGeneration }): Record<string, unknown> {
  const pinned = pinArguments(required);
  if (!required.hint.quote.flag) return pinned;
  const [object, flag] = required.hint.quote.flag;
  return { ...pinned, [object]: { ...asRecord({ value: pinned[object] }), [flag]: true } };
}

function pinArguments(required: { args: Record<string, unknown>; hint: ToolGeneration }): Record<string, unknown> {
  let args = required.args;
  for (const { path: [object, field], value } of required.hint.pinned) args = { ...args, [object]: { ...asRecord({ value: args[object] }), [field]: value } };
  return args;
}

function asRecord({ value }: { value: unknown }): Record<string, unknown> {
  return z.record(z.string(), z.unknown()).catch({}).parse(value);
}

function factValue(required: { args: unknown; fact: ToolGeneration['facts'][number] }): Review['reviewFacts'] {
  const value = valueAt({ value: required.args, path: required.fact.path });
  return typeof value === 'string' && value.trim() || typeof value === 'number' ? [{ label: required.fact.label, value: String(value).slice(0, 2048) }] : [];
}

function quotedAmount(required: { result: ExternalToolResult; hint: ToolGeneration }): number | undefined {
  const data = structured({ result: required.result });
  for (const candidate of required.hint.quote.amount) {
    const amount = z.coerce.number().finite().nonnegative().max(1e6).safeParse(valueAt({ value: data, path: candidate }));
    if (amount.success) return amount.data;
  }
  return undefined;
}

/** Rebuild the exact request the card reviewed: the same digest, the priced bound, no account authority. */
function effectRequest(required: Omit<Binding, 'call'> & { context: CallContext; call: { name: string; operationId: string; input: unknown } }): Outcome<EffectRequest> {
  const { call, definition, hint } = required;
  const entry = required.host.ledger.get({ context: required.context, operationId: call.operationId });
  if (!entry || entry.expiresAt <= required.host.clock.now({})) return localFailure({ code: 'expired', message: 'Generation price expired. Ask again for a fresh price.' });
  const args = { ...entry.review, tool: call.name, input: structuredClone(call.input) };
  const argumentsDigest = digest({ value: args });
  const configurationDigest = digest({ value: { revision: definition.revision, tool: required.toolName } });
  const money = { currency: hint.quote.unit.code, minorUnits: entry.minorUnits };
  const quote: GenerationCostQuote = { quoteId: 'quote:' + call.operationId, pluginId: required.pluginId, pluginDigest: digest({ value: definition.revision }),
    modelConfigurationDigest: configurationDigest, argumentsDigest, estimated: money, upperBound: money, pricingEvidenceId: 'price:' + call.operationId,
    expiresAt: entry.expiresAt, status: 'known' };
  const request: EffectRequest = { arguments: args, pluginDigest: digest({ value: definition.revision }), schemaFingerprint: digest({ value: definition.inputSchema }),
    envelope: { operationId: call.operationId, connectionId: definition.name, accountId: null, effects: [...definition.effects] as EffectRequest['envelope']['effects'],
      argumentsDigest, moneyExposure: null, requiredLimit: null },
    generation: { request: { operationId: call.operationId, connectionId: definition.name, argumentsDigest, configurationDigest }, quote } };
  entry.request = structuredClone(request);
  return { ok: true, value: request };
}

type Run = Binding & { context: CallContext; input: CallInput; signal?: AbortSignal; reservationId: string };

/** Submit exactly once; an unclear submit is never retried here. */
async function generate(required: Run): Promise<Outcome<unknown>> {
  const { input } = required;
  const submitted = await required.call({ context: required.context, tool: required.toolName, operationId: input.operationId,
    arguments: pinArguments({ args: input.arguments, hint: required.hint }), signal: required.signal });
  const jobId = submitted.ok && submitted.value.status === 'succeeded' ? valueAt({ value: structured({ result: submitted.value }), path: required.hint.job.id }) : undefined;
  if (typeof jobId !== 'string' || !jobId) return localFailure({ code: 'unavailable',
    message: 'Generation submit outcome is unclear. Check the provider job list before asking again; do not resubmit.' });
  const finished = await pollJob({ ...required, jobId });
  if (!finished.ok) return finished;
  return saveMedia({ ...required, jobId, uri: finished.value });
}

/** Honour the provider's poll interval (clamped to 1-30 s) under the overlay deadline. */
async function pollJob(required: Run & { jobId: string }): Promise<Outcome<string>> {
  const { hint, host } = required;
  const deadline = host.clock.now({}) + hint.job.timeoutSeconds * 1000;
  for (let attempt = 1; attempt <= 60 && !required.signal?.aborted; attempt++) {
    const reply = await required.call({ context: required.context, tool: hint.job.statusTool, operationId: `${required.input.operationId}:status:${attempt}`,
      arguments: { [hint.job.argument]: required.jobId }, signal: required.signal });
    const step = jobStep({ reply, hint, localGenerator: required.localGenerator });
    if (step.kind !== 'wait') return step.outcome;
    if (host.clock.now({}) + step.ms > deadline) break;
    await host.wait({ ms: step.ms, signal: required.signal });
  }
  return localFailure({ code: 'unavailable', message: `Generation job ${required.jobId} is still running. Check its status later; do not resubmit.` });
}

type Step = { kind: 'wait'; ms: number } | { kind: 'done'; outcome: Outcome<string> };
function jobStep(required: { reply: Outcome<ExternalToolResult>; hint: ToolGeneration; localGenerator?: boolean }): Step {
  if (!required.reply.ok) return { kind: 'wait', ms: 5000 };
  const result = required.reply.value;
  const status = valueAt({ value: structured({ result }), path: required.hint.job.status });
  const file = finishedFile({ result, hint: required.hint, status, localGenerator: required.localGenerator });
  if (file) return { kind: 'done', outcome: { ok: true, value: file } };
  if (typeof status === 'string' && required.hint.job.done.includes(status))
    return { kind: 'done', outcome: localFailure({ code: 'unavailable', message: 'The provider finished the job without a file link. No image was saved.' }) };
  if (result.status === 'failed' || (typeof status === 'string' && required.hint.job.failed.includes(status)))
    return { kind: 'done', outcome: localFailure({ code: 'unavailable', message: 'The provider reported that the generation failed. No image was saved.' }) };
  return { kind: 'wait', ms: pollAfter({ result, hint: required.hint }) * 1000 };
}

/** A resource_link wins; otherwise a done status must carry an https URL at the hinted path. */
function finishedFile(required: { result: ExternalToolResult; hint: ToolGeneration; status: unknown; localGenerator?: boolean }): string | undefined {
  const link = required.result.content.map(item => linkSchema.safeParse(item)).find(item => item.success)?.data;
  if (link && generatedSource({ url: link.data.uri, localGenerator: required.localGenerator })) return link.data.uri;
  const { url, done } = required.hint.job;
  if (!url || typeof required.status !== 'string' || !done.includes(required.status)) return undefined;
  const candidate = z.url().safeParse(valueAt({ value: structured(required), path: url })).data;
  return candidate && generatedSource({ url: candidate, localGenerator: required.localGenerator }) ? candidate : undefined;
}

function generatedSource({ url, localGenerator }: { url: string; localGenerator?: boolean }): boolean {
  const source = new URL(url);
  return !source.username && !source.password && (source.protocol === 'https:' ||
    (source.protocol === 'http:' && localGenerator === true && isLoopbackHostname({ hostname: source.hostname })));
}

const linkSchema = z.object({ type: z.literal('json'), data: z.object({ type: z.literal('resource_link'), uri: z.url(), name: z.string() }) });

function pollAfter(required: { result: ExternalToolResult; hint: ToolGeneration }): number {
  const field = required.hint.job.pollAfter;
  const named = valueAt({ value: structured(required), path: field });
  const texts = required.result.content.flatMap(item => z.object({ type: z.literal('text'), text: z.string() }).safeParse(item).data?.text ?? []);
  const written = texts.join('\n').match(new RegExp(field.at(-1)! + '\\D{0,4}(\\d{1,3})'))?.[1];
  const seconds = z.coerce.number().finite().safeParse(named ?? written);
  return Math.min(30, Math.max(1, seconds.success ? seconds.data : 5));
}

/** Import the finished file before its signed URL expires, with provenance and credit. */
async function saveMedia(required: Run & { jobId: string; uri: string }): Promise<Outcome<unknown>> {
  const { hint, input, context } = required;
  const prompt = valueAt({ value: input.arguments, path: hint.media.prompt });
  const model = hint.media.model ? valueAt({ value: input.arguments, path: hint.media.model }) : undefined;
  const text = ({ value }: { value: unknown }) => typeof value === 'string' && value.trim() ? value.slice(0, 2000) : null;
  const provenance = { operationId: input.operationId, source: 'agent-plugin-generation', prompt: text({ value: prompt }), model: text({ value: model }), seed: null, cost: null,
    vendorTerms: null, rights: { evidenceId: hint.media.evidenceId, license: hint.media.license, permittedUses: hint.media.permittedUses },
    quoteId: 'quote:' + input.operationId, providerJobId: required.jobId, reservationId: required.reservationId };
  const imported = await required.host.media.importAsset({ context, request: { sourceUrl: required.uri, allowLocal: required.localGenerator && isLoopbackHostname({ hostname: new URL(required.uri).hostname }), operationId: input.operationId, provenance } }, { signal: required.signal });
  if (!imported.ok) return imported;
  const details = { title: hint.title, credit: hint.media.credit, ...(text({ value: prompt }) ? { alt: text({ value: prompt })!, caption: text({ value: prompt })! } : {}) };
  const updated = await required.host.media.updateDetails({ context, assetId: imported.value.record.id, details }, { signal: required.signal });
  const asset = updated.ok ? updated.value : imported.value;
  const media = mediaItem({ asset });
  const contentUrl = '/api/media/' + encodeURIComponent(media.id) + '/content';
  const size = await savedSize({ ...required, assetId: media.id });
  return { ok: true, value: { media, contentUrl, width: size?.width ?? null, height: size?.height ?? null, jobId: required.jobId, saved: 'media-library',
    show: showImage } };
}

/** The model reads this tool result, not plugin guidance, so the result itself says how to show the picture. */
const showImage = 'Show this image in the chat now: call assistant_render_ui with one Image component whose url is contentUrl and whose description is media.alt. '
  + 'Then tell the owner it is saved in Media. Do not paste the media ID or file name instead of the picture.';

/** Intrinsic pixel size of the saved file; undefined when it cannot be read. Bounded like the guarded importer. */
async function savedSize(required: Run & { assetId: string }) {
  const read = await required.host.media.readImage({ context: required.context, assetId: required.assetId, maxBytes: 10_000_000 }, { signal: required.signal });
  return read.ok ? imageSize({ bytes: read.value.bytes }) : undefined;
}

function structured(required: { result: ExternalToolResult }): unknown {
  return required.result.content.map(item => z.object({ type: z.literal('json'), data: z.record(z.string(), z.unknown()) }).safeParse(item).data?.data)
    .find(data => data && data.type !== 'resource_link');
}

function valueAt(required: { value: unknown; path: readonly string[] }): unknown {
  let current = required.value;
  for (const segment of required.path) current = current !== null && typeof current === 'object' ? (current as Record<string, unknown>)[segment] : undefined;
  return current;
}

function digest(required: { value: unknown }): string {
  const result = digestArguments({ arguments: required.value });
  if (!result.ok) throw new Error('Generation digest unavailable');
  return result.value;
}

function refused<T>(required: { message: string }): Outcome<T> {
  return localFailure({ code: 'forbidden', message: required.message });
}
