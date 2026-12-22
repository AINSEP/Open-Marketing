import { useT } from '@jini-ai/ui';
/** Brand presentation and the existing tool/card/operation lifecycle; the server owns validation. */
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { z } from 'zod';
import { idSchema } from '@open-marketing/contracts';
import type { ConfirmationCard, ToolCall } from '@open-marketing/contracts';
import { sameWatchInput, useWatchSurface, type WatchMode } from '../../../features/chat-run/index.js';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { useProjectionRevision } from '../../../shared/api/projections.js';

/** Widget-local display shape. Opaque visual/asset values must survive text edits unchanged. */
const kitDisplaySchema = z.object({
  business: z.object({ name: z.string(), facts: z.array(z.string()) }),
  offers: z.array(z.object({ name: z.string(), facts: z.array(z.string()) })),
  audience: z.object({ pains: z.array(z.string()), goals: z.array(z.string()) }),
  voice: z.object({ use: z.array(z.string()), avoid: z.array(z.string()) }),
  prohibitedClaims: z.array(z.string()), colours: z.array(z.object({ hex: z.string(), role: z.string() })), fonts: z.array(z.object({ family: z.string(), role: z.string() })),
  logoAssetIds: z.array(idSchema), assetIds: z.array(z.json()),
});
const revisionDisplaySchema = z.object({ revision: z.number(), status: z.enum(['draft', 'confirmed']), at: z.number(), kit: kitDisplaySchema });
type DisplayKit = z.infer<typeof kitDisplaySchema>;
type DisplayRevision = z.infer<typeof revisionDisplaySchema>;
/** Use the same validated, workspace-scoped brand read in the editor and checklist. */
export async function readBrandRevision(required: Pick<BrandProfileProps, 'api' | 'runtime'> & { name: 'om_brand_get' | 'om_brand_confirmed'; signal?: AbortSignal }): Promise<DisplayRevision | null> {
  const result = await required.api.tool?.({ call: { name: required.name, input: {}, operationId: required.runtime.ids.next({}) }, signal: required.signal });
  if (!result?.ok || result.value.status !== 'completed') throw new Error('Brand read unavailable');
  return revisionDisplaySchema.nullable().parse(result.value.output);
}
async function readBrandProfile(required: Pick<BrandProfileProps, 'api' | 'runtime'> & { signal?: AbortSignal }) {
  const [next, approved] = await Promise.all([
    readBrandRevision({ ...required, name: 'om_brand_get' }), readBrandRevision({ ...required, name: 'om_brand_confirmed' }),
  ]);
  return { next, approved };
}
/** Dependencies come from WorkspaceCanvas; sample mode performs no requests. */
export interface BrandProfileProps { watch?: WatchMode; api: StudioApiPort; runtime: StudioRuntime; sample: boolean; onOpenChat: () => void }
const emptyKit: DisplayKit = { business: { name: '', facts: [] }, offers: [], audience: { pains: [], goals: [] }, voice: { use: [], avoid: [] },
  prohibitedClaims: [], colours: [], fonts: [], logoAssetIds: [], assetIds: [] };
const operationStatuses = { cancelled: 'cancelled', interrupted: 'interrupted', failed: 'failed' };
const saveName = 'om_brand_save_draft';
const stagedVoice = z.object({ kit: z.object({ voice: kitDisplaySchema.shape.voice }) });
const conflictNotice = 'Brand changed elsewhere. Copy your edits, then Refresh';

/** Preserve list edits as text until Save; O(b) time/space for the bounded kit. */
function editForm(required: { kit: DisplayKit; firstOfferKey: number }) {
  const kit = required.kit;
  return { logos: kit.logoAssetIds.join('\n'), fonts: kit.fonts.map(font => font.family + ' | ' + font.role).join('\n'), colours: kit.colours.map(colour => colour.hex + ' ' + colour.role).join('\n'),
    businessName: kit.business.name, businessFacts: kit.business.facts.join('\n'),
    offers: kit.offers.map((offer, index) => ({ key: required.firstOfferKey + index, name: offer.name, facts: offer.facts.join('\n') })),
    audiencePains: kit.audience.pains.join('\n'), audienceGoals: kit.audience.goals.join('\n'),
    voiceUse: kit.voice.use.join('\n'), voiceAvoid: kit.voice.avoid.join('\n'), prohibitedClaims: kit.prohibitedClaims.join('\n') };
}
type BrandForm = ReturnType<typeof editForm>;
type TextField = Exclude<keyof BrandForm, 'offers'>;
const textFields: { field: TextField; label: string; handle: string }[] = [
  { field: 'businessFacts', label: 'Business facts', handle: 'brand-business-facts' },
  { field: 'audiencePains', label: 'Audience pains', handle: 'brand-audience-pains' }, { field: 'audienceGoals', label: 'Audience goals', handle: 'brand-audience-goals' },
  { field: 'voiceUse', label: 'Voice: use', handle: 'brand-voice-use' }, { field: 'voiceAvoid', label: 'Voice: avoid', handle: 'brand-voice-avoid' },
  { field: 'prohibitedClaims', label: 'Prohibited claims', handle: 'brand-prohibited-claims' },
];
/** Newlines separate facts; blank lines carry no fact. Server schemas enforce all domain bounds. */
function formValues({ form }: { form: BrandForm }) {
  return { ...form, offers: form.offers.map(({ name, facts }) => ({ name, facts })) };
}
function lines(required: { text: string }): string[] { return required.text.split('\n').map(line => line.trim()).filter(Boolean); }
function readColour({ line }: { line: string }) {
  const [hex, ...words] = line.split(/\s+/);
  return { hex, role: words.join(' ') };
}
function readFont({ line }: { line: string }) {
  const [family, ...use] = line.split('|');
  return { family: family.trim(), role: use.join('|').trim() };
}
function brandSwatches({ text }: { text: string }) {
  return lines({ text }).map(line => readColour({ line })).filter(({ hex }) => /^#[\da-f]{6}$/i.test(hex));
}
/** Text edits replace only editable fields, retaining opaque server data. O(b) time/space. */
function editedKit(required: { form: BrandForm; original: DisplayKit }): DisplayKit {
  const form = required.form;
  const original = required.original;
  const visuals = editForm({ kit: original, firstOfferKey: 0 });
  return { ...original, logoAssetIds: form.logos === visuals.logos ? original.logoAssetIds : lines({ text: form.logos }),
    colours: form.colours === visuals.colours ? original.colours : lines({ text: form.colours }).map(line => readColour({ line })),
    fonts: form.fonts === visuals.fonts ? original.fonts : lines({ text: form.fonts }).map(line => readFont({ line })),
    business: { name: form.businessName, facts: lines({ text: form.businessFacts }) },
    offers: form.offers.map(offer => ({ name: offer.name, facts: lines({ text: offer.facts }) })),
    audience: { pains: lines({ text: form.audiencePains }), goals: lines({ text: form.audienceGoals }) },
    voice: { use: lines({ text: form.voiceUse }), avoid: lines({ text: form.voiceAvoid }) }, prohibitedClaims: lines({ text: form.prohibitedClaims }) };
}

/** One retained operation, explicit Refresh, no polling or write retries. Typed text survives conflicts.
 * Success requires a completed operation read followed by both current profile reads.
 * @example useBrandProfile({ api, runtime, sample: false, onOpenChat });
 * @complexity O(b) form work for a server-bounded kit; constant requests per action, HTTP adapter deadlines.
 */
export function useBrandProfile(required: BrandProfileProps) {
  const t = useT();
  const [latest, setLatest] = useState<DisplayRevision | null>(null);
  const [confirmed, setConfirmed] = useState<DisplayRevision | null>(null);
  const [form, setForm] = useState(() => editForm({ kit: emptyKit, firstOfferKey: 0 }));
  const nextOfferKey = useRef(0);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [notice, setNotice] = useState('');
  const [operationStatus, setOperationStatus] = useState<'cancelled' | 'interrupted' | 'failed' | null>(null);
  const [error, setError] = useState('');
  const [card, setCard] = useState<ConfirmationCard | null>(null);
  const operation = useRef<{ id: string; kind: 'save' | 'confirm'; cardId?: string } | null>(null);
  const controller = useRef<AbortController | null>(null);
  const revision = useProjectionRevision({ revisions: required.api.projections, projection: 'brand' });
  const seenRevision = useRef(revision);
  const original = latest?.kit ?? emptyKit;
  const saveInput = { kit: editedKit({ form, original }), expectedRevision: latest?.revision ?? 0 };
  const dirty = !sameWatchInput({ left: formValues({ form }), right: formValues({ form: editForm({ kit: original, firstOfferKey: 0 }) }) });
  const disabled = busy || pending || conflict || !loaded || !required.api.operation;
  const watchedCard = useWatchSurface({ watch: required.watch, name: saveName,
    dirty: () => dirty,
    screen: () => ({ brandRevision: loaded ? saveInput.expectedRevision : undefined }),
    inspect({ call, projected }) {
      if (disabled) return;
      if (!projected) return saveInput;
      const requested = stagedVoice.safeParse(call.input);
      return !dirty && requested.success ? { ...saveInput, kit: { ...saveInput.kit, voice: requested.data.kit.voice } } : null;
    },
  });
  const lock = useRef(false);
  const applyProfile = ({ next, approved, replaceForm }: Awaited<ReturnType<typeof readBrandProfile>> & { replaceForm: boolean }): void => {
    setLatest(next); setConfirmed(approved); setLoaded(true);
    if (replaceForm) {
      const replacement = editForm({ kit: next?.kit ?? emptyKit, firstOfferKey: nextOfferKey.current });
      nextOfferKey.current += replacement.offers.length;
      setForm(replacement); setConflict(false);
    }
  };
  /** Apply both reads together; a conflict read updates evidence without discarding the editor. */
  const load = async (input: { replaceForm: boolean }): Promise<boolean> => {
    const signal = controller.current?.signal;
    const profile = await readBrandProfile({ ...required, signal });
    if (signal?.aborted) return false;
    applyProfile({ ...profile, ...input });
    return true;
  };
  const markConflict = (): void => { operation.current = null; setPending(false); setCard(null); setConflict(true); setNotice(conflictNotice); };
  /** Recover only the current operation's card. A failed read retains its identity for Refresh. */
  const readCard = async (input: { id: string; cardId: string }): Promise<void> => {
    const found = await required.api.approvalCard?.({ cardId: input.cardId, signal: controller.current?.signal });
    if (controller.current?.signal.aborted) return;
    if (!found?.ok || found.value.operationId !== input.id || found.value.cardId !== input.cardId) { setError('Approval unavailable. Refresh to check again.'); return; }
    setCard(found.value); setNotice('Review the request, then Refresh to check the result.');
  };
  /** Only operation completion permits success. Unknown errors retain the operation; conflict preserves edits. */
  const reconcile = async (): Promise<'save' | 'confirm' | null> => {
    const active = operation.current;
    if (!active) return null;
    const result = await required.api.operation?.({ operationId: active.id, signal: controller.current?.signal });
    if (controller.current?.signal.aborted) return null;
    if (!result?.ok || result.value.operationId !== active.id) { setError('Operation unavailable. Refresh before another submission.'); return null; }
    const value = result.value;
    switch (value.status) {
      case 'completed': return active.kind;
      case 'pending': {
        const cardId = value.cardId ?? active.cardId;
        if (cardId) await readCard({ id: active.id, cardId });
        return null;
      }
      case 'unknown':
        setCard(null);
        if (value.error.code === 'conflict') markConflict();
        else setError('Outcome unresolved. Refresh before another submission.');
        return null;
      default:
        operation.current = null; setPending(false); setCard(null); setOperationStatus(value.status);
        return null;
    }
  };
  /** Refresh always reloads both reads; unresolved or conflicting operations keep the typed form. */
  const refreshData = async (): Promise<boolean> => {
    const active = operation.current;
    const completed = await reconcile();
    const refreshed = await load({ replaceForm: completed !== null || active === null });
    if (!completed || !refreshed) return false;
    operation.current = null; setPending(false); setCard(null); setNotice(completed === 'save' ? 'Saved' : 'Confirmed');
    return true;
  };
  /** Serialize actions and suppress replies after teardown using the injected abort seam. */
  const perform = async (input: { work: () => Promise<unknown> }): Promise<void> => {
    if (lock.current || controller.current?.signal.aborted) return;
    const signal = controller.current?.signal;
    lock.current = true; setBusy(true); setError(''); setNotice(''); setOperationStatus(null);
    try { await input.work(); }
    catch { if (!signal?.aborted) setError('Brand response unavailable. Refresh before another submission.'); }
    finally { if (!signal?.aborted) { lock.current = false; setBusy(false); } }
  };
  const rejected = ({ code }: { code?: string }): void => {
    switch (code) {
      case 'conflict': markConflict(); break;
      case 'invalid_input': operation.current = null; setPending(false); setError('Brand request rejected. Check the fields, then Refresh.'); break;
      default: setError('Brand outcome unavailable. Refresh before another submission.');
    }
  };
  /** Dispatch once with a new identity, then read that operation even if dispatch returned completed. */
  const write = async (input: { kind: 'save' | 'confirm'; name: typeof saveName | 'om_brand_confirm'; input: ToolCall['input'] },
    watched?: { operationId: string; continuation: Pick<Parameters<NonNullable<StudioApiPort['tool']>>[0], 'runId' | 'frontendSessionId' | 'watchToken'> }): Promise<void> => {
    if (!loaded || operation.current || conflict) return;
    const id = watched?.operationId ?? required.runtime.ids.next({}); operation.current = { id, kind: input.kind }; setPending(true); setCard(null);
    const result = await required.api.tool?.({ ...watched?.continuation, call: { name: input.name, input: input.input, operationId: id }, signal: controller.current?.signal });
    if (controller.current?.signal.aborted) return;
    if (result?.ok && result.value.status === 'pending') operation.current = { id, kind: input.kind, cardId: result.value.cardId };
    if (!watched && !result?.ok) { rejected({ code: result?.error.code }); return; }
    const applied = await refreshData();
    if (watched) required.watch?.decided({ operationId: id, status: applied ? 'Applied' : 'Outcome unknown' });
  };
  useEffect(() => {
    const active = required.runtime.abort(); controller.current = active; lock.current = false;
    if (!required.sample) void perform({ work: () => load({ replaceForm: true }) });
    return () => active.abort();
  }, [required.api, required.runtime, required.sample]);
  const applyExternal = useEffectEvent((profile: Awaited<ReturnType<typeof readBrandProfile>>) => {
    const changed = profile.next?.revision !== latest?.revision;
    applyProfile({ ...profile, replaceForm: changed && !dirty && !conflict });
    if (changed && dirty) { setConflict(true); setNotice(conflictNotice); }
  });
  useEffect(() => {
    if (!loaded || busy || pending || watchedCard || required.sample || seenRevision.current === revision) return;
    const { api, runtime } = required;
    const active = runtime.abort();
    void readBrandProfile({ api, runtime, signal: active.signal }).then(profile => {
      if (active.signal.aborted || lock.current || operation.current) return;
      seenRevision.current = revision;
      applyExternal(profile);
    }).catch(() => {
      if (!active.signal.aborted) setError('Brand response unavailable. Refresh before another submission.');
    });
    return () => active.abort();
  }, [required.api, required.runtime, required.sample, loaded, busy, pending, watchedCard, revision]);
  const setText = ({ field }: { field: TextField }) => ({ value }: { value: string }): void => {
    setForm(current => ({ ...current, [field]: value }));
  };
  /** Retain the existing DOM handles on the fields driven by the watch surface. */
  const changeText = ({ field }: { field: TextField }) => (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>): void => {
    setText({ field })({ value: event.currentTarget.value });
  };
  const changeOffer = (input: { key: number; field: 'name' | 'facts' }) => (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>): void => {
    const text = event.currentTarget.value; setForm(current => ({ ...current, offers: current.offers.map(offer => offer.key === input.key ? { ...offer, [input.field]: text } : offer) }));
  };
  const removeOffer = (input: { key: number }) => (): void => { setForm(current => ({ ...current, offers: current.offers.filter(offer => offer.key !== input.key) })); };
  const addOffer = (): void => {
    const key = nextOfferKey.current++;
    setForm(current => current.offers.length >= 20 ? current : { ...current, offers: [...current.offers, { key, name: '', facts: '' }] });
  };
  const save = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const request = { kind: 'save', name: saveName, input: saveInput } as const;
    if (required.watch?.watched({ name: saveName })) {
      required.watch.submit({ name: saveName, value: saveInput, work: watched => perform({ work: () => write(request, watched) }) });
      return;
    }
    void perform({ work: () => write(request) });
  };
  const confirm = (): void => {
    if (latest?.status !== 'draft' || required.watch?.watched({ name: saveName })) return;
    void perform({ work: () => write({ kind: 'confirm', name: 'om_brand_confirm', input: { revision: latest.revision } }) });
  };
  const refresh = (): void => { void perform({ work: refreshData }); };
  const onWatchDecision = ({ recorded }: { recorded: boolean }): void => {
    if (!recorded || !watchedCard) return;
    operation.current = { id: watchedCard.operationId, kind: 'save' };
    void perform({ work: async () => {
      const applied = await refreshData();
      required.watch?.decided({ operationId: watchedCard.operationId, status: applied ? 'Applied' : operation.current ? 'Outcome unknown' : '' });
    } });
  };
  return { latest, confirmed, busy, pending, watchedCard, onWatchDecision,
    notice: operationStatus ? t('Operation {status}. Review before submitting again.', { status: t(operationStatuses[operationStatus]) }) : notice && t(notice),
    error: error && t(error), card, save, confirm, refresh, addOffer,
    disabled: disabled || !!watchedCard,
    businessName: { value: form.businessName, onChange: changeText({ field: 'businessName' }) },
    fields: textFields.map(item => ({ ...item, label: t(item.label), value: form[item.field], onChange: changeText(item) })),
    offers: form.offers.map((offer, index) => ({ ...offer, index, onNameChange: changeOffer({ key: offer.key, field: 'name' }), onFactsChange: changeOffer({ key: offer.key, field: 'facts' }), remove: removeOffer(offer) })),
    logos: { value: form.logos, onValueChange: setText({ field: 'logos' }) },
    colours: { value: form.colours, onValueChange: setText({ field: 'colours' }) },
    fonts: { value: form.fonts, onValueChange: setText({ field: 'fonts' }) },
    swatches: brandSwatches({ text: form.colours }).map((swatch, index) => ({ ...swatch, index })) };
}

/** Offer controls bind through hook-prepared callbacks; no closures in the TSX row. */
export type BrandOfferProps = ReturnType<typeof useBrandProfile>['offers'][number];
/** Textarea props are derived from the same editor state. */
export type BrandFieldProps = ReturnType<typeof useBrandProfile>['fields'][number];
