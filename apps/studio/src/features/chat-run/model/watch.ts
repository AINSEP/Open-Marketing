import { useLayoutEffect, useRef } from 'react';
import { z } from 'zod';
import { canonicalizeArguments, watchMessageSchema, watchPreferenceSchema, type ConfirmationCard, type StudioScreen, type ToolCall, type WatchMessage } from '@open-marketing/contracts';
import { agentHandleSegment, resolveHandleSelector } from '@jini-ai/core/agent-handles';
import { usePortSnapshot } from '../../../shared/ui/index.js';
import { pageTabHandle } from '../../../shared/ui/page-tab-handles.js';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import type { createStudioPageDriver } from './page-actions.js';
import { createScreenContext } from './screen-context.js';

type Preference = typeof watchPreferenceSchema.options[number];
type Status = '' | 'Working on screen' | 'Working in background' | 'Watch paused' | 'Unsent' | 'Pending' | 'Applied' | 'Outcome unknown' | 'This action is available in background.';
type Surface = {
  name: string;
  inspect(input: { call: ToolCall; projected?: boolean }): ToolCall['input'] | undefined;
  dirty(): boolean;
  prepare?(): void;
  screen(): Partial<StudioScreen>;
};
type Snapshot = { preference: Preference; status: Status; card: ConfirmationCard | null; destination?: 'Brand profile' | 'Library' };
type Continuation = Pick<Parameters<NonNullable<StudioApiPort['tool']>>[0], 'runId' | 'frontendSessionId' | 'watchToken'>;
type Sequence = { deadline: number; runId: string; call: ToolCall; controller: AbortController; surface?: Surface; permit?: { continuation: Continuation; task?: Promise<void> } };
const empty: Snapshot = { preference: 'auto', status: '', card: null };
const idle = { getSnapshot: () => empty, subscribe: () => () => {} };
const preferenceKey = 'om.watch.preference';
// Leave the changed field visible through Studio's 1.2 s highlight before saving.
const brandPreviewMs = 1400;
const voiceSchema = z.object({ kit: z.object({ voice: z.object({ use: z.string().array(), avoid: z.string().array() }) }) });
const assetSchema = z.object({ assetId: z.string() });
const bindings = {
  om_brand_save_draft: { page: 'creative', tab: 'brand-profile' },
  om_media_trash: { page: 'media-library', tab: 'library' },
} as const;

function preferenceFrom({ storage }: { storage?: Pick<Storage, 'getItem'> }): Preference {
  try { return watchPreferenceSchema.parse(storage?.getItem(preferenceKey)); }
  catch { /* Missing or corrupt preferences use automatic watching. */ return 'auto'; }
}
function bindingFor({ name }: { name: string }) { return bindings[name as keyof typeof bindings]; }

/** Compare the real form serializer with the bounded, normalized catalog input. */
export function sameWatchInput({ left, right }: { left: unknown; right: unknown }): boolean {
  const a = canonicalizeArguments({ arguments: left });
  const b = canonicalizeArguments({ arguments: right });
  return a.ok && b.ok && a.value === b.value;
}

export type WatchMode = ReturnType<typeof createWatchMode>;

/** One foreground sequence per Studio. The server admits effects and owns all approval choices. */
export function createWatchMode(required: {
  root: HTMLElement; runtime: StudioRuntime; page: ReturnType<typeof createStudioPageDriver>;
  currentRun(): { runId: string; frontendSessionId?: string } | null;
  bindToken(): string | undefined; storage?: Pick<Storage, 'getItem' | 'setItem'>;
}) {
  const { root, page, runtime } = required;
  const doc = root.ownerDocument;
  const { driver } = page;
  const listeners = new Set<() => void>();
  const surfaces = new Map<string, Surface>();
  let snapshot = { ...empty, preference: preferenceFrom(required) };
  let sequence: Sequence | undefined;
  let offer: ((required: { accepted: boolean }) => void) | undefined;
  function update(change: Partial<Snapshot>): void {
    snapshot = { ...snapshot, ...change };
    for (const listener of listeners) listener();
  }
  function stop({ status = '' }: { status?: Status }): void {
    offer?.({ accepted: false }); offer = undefined;
    sequence?.controller.abort();
    sequence = undefined;
    page.clearHighlight();
    update({ status, card: null, destination: undefined });
  }
  const foreground = () => doc.visibilityState === 'visible' && doc.hasFocus();
  const { read: screen, dispose: disposeScreen, visibleItems } = createScreenContext({ root });
  function onView({ call }: { call: ToolCall }): boolean {
    const binding = bindingFor(call);
    const current = screen();
    return current?.page === binding?.page && current?.tab === binding?.tab;
  }
  function live(input: Sequence): boolean {
    return sequence === input && !input.controller.signal.aborted && foreground() && required.currentRun()?.runId === input.runId;
  }
  const interrupted: EventListener = event => {
    if (!event.isTrusted || !sequence || snapshot.status !== 'Working on screen') return;
    if ((event.target as Element | null)?.closest?.('[data-watch-resume]')) return;
    page.clearHighlight();
    update({ status: 'Watch paused' });
  };
  const userInput: EventListener = event => {
    if (event.isTrusted && sequence && !snapshot.card && (event.target as Element | null)?.closest?.('[data-agent-page]')) stop({ status: 'Unsent' });
  };
  function lostFocus(): void {
    if (offer && snapshot.preference === 'auto') offer({ accepted: true });
    if (sequence && !snapshot.card) end();
  }
  doc.addEventListener('pointerdown', interrupted, true);
  doc.addEventListener('keydown', interrupted, true);
  doc.addEventListener('input', userInput, true);
  doc.defaultView?.addEventListener('blur', lostFocus);
  const observer = new MutationObserver(() => {
    if (sequence?.surface && !onView(sequence)) stop({ status: snapshot.card ? 'Pending' : 'Unsent' });
  });
  observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-selected', 'data-agent-page'] });

  async function until(input: Sequence, options: { ready(): boolean; attempts?: number }): Promise<boolean> {
    for (let attempt = 0; attempt < (options.attempts ?? 100); attempt++) {
      if (!live(input) || runtime.clock.now({}) >= input.deadline) return false;
      if (snapshot.status !== 'Watch paused' && options.ready()) return true;
      await runtime.timers.wait({ delayMs: 100, signal: input.controller.signal });
    }
    return false;
  }
  function control({ handle }: { handle: string }): HTMLElement | undefined {
    const matches = root.querySelectorAll<HTMLElement>(resolveHandleSelector({ handle }));
    return matches.length === 1 && !matches[0].closest('[hidden]') ? matches[0] : undefined;
  }
  async function open(input: Sequence): Promise<Surface | undefined> {
    const binding = bindingFor(input.call);
    if (screen()?.page !== binding.page) await driver.navigate({ page: binding.page });
    const handle = pageTabHandle({ ...binding, kind: 'tab', id: binding.tab });
    if (!await until(input, { ready: () => Boolean(control({ handle })) })) return;
    if (!onView(input)) await driver.click({ handle });
    if (!await until(input, { ready: () => onView(input) && Boolean(surfaces.get(input.call.name)) })) return;
    return surfaces.get(input.call.name);
  }
  async function point({ handle }: { handle: string }): Promise<void> {
    await driver.scrollTo({ handle });
    await driver.highlight({ handle, durationMs: 3000 });
  }
  async function fill(input: Sequence): Promise<void> {
    const voice = voiceSchema.safeParse(input.call.input);
    if (!voice.success || input.call.name !== 'om_brand_save_draft') return;
    for (const [field, lines] of Object.entries(voice.data.kit.voice)) {
      const handle = 'brand-voice-' + field;
      if (!await until(input, { ready: () => onView(input) && Boolean(control({ handle })) })) return;
      const text = lines.join('\n');
      const target = control({ handle });
      if (target instanceof HTMLTextAreaElement && target.value === text) continue;
      await page.fill({ handle, text });
      await point({ handle });
      await runtime.timers.wait({ delayMs: 150, signal: input.controller.signal });
    }
  }
  function matches(input: Sequence, options?: { projected: boolean }): boolean {
    return onView(input) && sameWatchInput({ left: input.surface?.inspect({ call: input.call, ...options }), right: input.call.input });
  }
  async function waitForCleanForm(input: Sequence): Promise<boolean> {
    const ready = () => ![...surfaces.values()].some(surface => surface.dirty());
    if (!ready()) update({ status: 'Watch paused' });
    return until(input, { ready });
  }
  async function stage({ message }: { message: Extract<WatchMessage, { phase: 'stage' }> }): Promise<string> {
    if (!foreground()) { update({ status: 'Working in background' }); return 'background'; }
    if (sequence || offer) return 'background';
    if (!bindingFor(message.call)) return 'unsent';
    const input: Sequence = { ...message, controller: runtime.abort(), deadline: runtime.clock.now({}) + 11000 };
    sequence = input;
    update({ status: 'Working on screen', destination: message.call.name === 'om_brand_save_draft' ? 'Brand profile' : 'Library' });
    await runtime.timers.wait({ delayMs: 0, signal: input.controller.signal });
    if (!live(input) || !await waitForCleanForm(input)) return 'unsent';
    input.surface = await open(input);
    if (!input.surface || !await until(input, { ready: () => input.surface?.inspect({ call: input.call, projected: true }) !== undefined })) return 'unsent';
    if (!matches(input, { projected: true })) return 'unsent';
    input.surface.prepare?.();
    await fill(input);
    if (message.call.name === 'om_brand_save_draft') await runtime.timers.wait({ delayMs: brandPreviewMs, signal: input.controller.signal });
    await pointAtMedia(input);
    return await until(input, { ready: () => matches(input), attempts: 5 }) ? 'ready' : 'unsent';
  }
  async function pointAtMedia(input: Sequence): Promise<void> {
    const asset = assetSchema.safeParse(input.call.input);
    const preview = asset.success && mediaCard({ id: asset.data.assetId })?.querySelector('[data-jini-part="media.preview"]');
    const handle = preview && preview.getAttribute('data-agent-element');
    if (handle && live(input) && onView(input)) await point({ handle });
  }
  function mediaCard({ id }: { id: string }): HTMLElement | undefined {
    return Array.from(root.querySelectorAll<HTMLElement>('[data-jini-part="media.card"][data-media-id]'))
      .find(card => card.dataset.mediaId === id && !card.closest('[hidden]'));
  }
  async function submitControl(input: Sequence): Promise<HTMLButtonElement | undefined> {
    if (input.call.name === 'om_brand_save_draft') {
      const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-watch-submit="brand"]:not(:disabled)')).filter(button => !button.closest('[hidden]'));
      return buttons.length === 1 ? buttons[0] : undefined;
    }
    const card = mediaCard({ id: assetSchema.parse(input.call.input).assetId });
    const trigger = card?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
    const menuId = trigger?.getAttribute('aria-controls');
    if (!trigger || !menuId || trigger.disabled) return;
    const item = () => doc.getElementById(menuId)?.querySelector<HTMLButtonElement>('[data-om-media-action="trash"]:not(:disabled)');
    if (!item()) trigger.click();
    if (await until(input, { ready: () => Boolean(item()) })) return item() ?? undefined;
  }
  async function submit(input: Sequence): Promise<string> {
    const run = required.currentRun();
    const watchToken = required.bindToken();
    if (!run?.frontendSessionId || !watchToken || !await until(input, { ready: () => matches(input) })) return 'unsent';
    const button = await submitControl(input);
    if (!button || button.closest('[hidden]') || !matches(input)) return 'unsent';
    const permit: NonNullable<Sequence['permit']> = { continuation: { runId: run.runId, frontendSessionId: run.frontendSessionId, watchToken } };
    input.permit = permit;
    button.click();
    if (!await until(input, { ready: () => Boolean(permit.task) })) return 'unsent';
    await permit.task;
    return 'submitted';
  }
  async function review(input: Sequence, { card }: { card: ConfirmationCard }): Promise<string> {
    if (!matches(input) || snapshot.status === 'Watch paused') return 'fallback';
    update({ status: 'Pending', card });
    const handle = 'approval-card-' + agentHandleSegment({ value: card.cardId });
    if (!await until(input, { ready: () => Boolean(control({ handle })), attempts: 5 })) return 'fallback';
    await point({ handle });
    return 'ready';
  }
  async function offerBackground(): Promise<string> {
    if (offer || sequence) return 'background';
    if (!foreground() || snapshot.preference === 'auto') { update({ status: 'Working in background' }); return 'background'; }
    update({ status: 'This action is available in background.' });
    const choice = Promise.withResolvers<boolean>();
    const settle = ({ accepted }: { accepted: boolean }) => choice.resolve(accepted);
    offer = settle;
    const timer = runtime.timers.schedule({ delayMs: 11000, callback: () => choice.resolve(false) });
    const accepted = await choice.promise;
    runtime.timers.cancel({ handle: timer });
    if (offer === settle) { offer = undefined; update({ status: accepted ? 'Working in background' : 'Unsent' }); }
    return accepted ? 'background' : 'unsent';
  }
  async function continueWatch({ message }: { message: Extract<WatchMessage, { phase: 'review' | 'submit' }> }): Promise<string> {
    const active = sequence;
    const operationId = message.phase === 'review' ? message.card.operationId : message.operationId;
    if (!active || active.call.operationId !== operationId || !live(active)) return 'unsent';
    active.deadline = runtime.clock.now({}) + 4000;
    const result = message.phase === 'review' ? await review(active, message) : await submit(active);
    if (sequence === active && (result === 'unsent' || result === 'fallback'))
      stop({ status: result === 'fallback' ? 'Pending' : 'Unsent' });
    return result;
  }
  function end(): void {
    if (sequence || offer) stop({ status: snapshot.card || sequence?.call.name === 'om_brand_save_draft' ? '' : sequence?.permit?.task ? 'Outcome unknown' : 'Unsent' });
    else if (snapshot.status === 'Working on screen' || snapshot.status === 'Working in background') stop({});
  }
  function failSequence({ runId }: { runId: string }): void {
    if (sequence?.runId !== runId) return;
    stop({ status: snapshot.card ? 'Pending' : sequence.permit?.task ? 'Outcome unknown' : 'Unsent' });
  }
  async function execute({ input }: { input: unknown }): Promise<string> {
    const parsed = watchMessageSchema.safeParse(input);
    if (!parsed.success || parsed.data.runId !== required.currentRun()?.runId) return 'unsent';
    const message = parsed.data;
    if (message.phase === 'offer') return offerBackground();
    try {
      if (message.phase !== 'stage') return await continueWatch({ message });
      const result = await stage({ message });
      if (result === 'unsent' && sequence?.call === message.call) stop({ status: 'Unsent' });
      return result;
    } catch {
      failSequence(message);
      return 'unsent';
    }
  }
  return {
    getSnapshot: () => snapshot, screen, visibleItems,
    subscribe({ listener }: { listener: () => void }) { listeners.add(listener); return () => listeners.delete(listener); },
    register(surface: Surface) {
      surfaces.set(surface.name, surface);
      return () => { if (surfaces.get(surface.name) === surface) surfaces.delete(surface.name); };
    },
    preference({ value }: { value: Preference }) {
      try { required.storage?.setItem(preferenceKey, value); } catch { /* Keep the local setting for this window. */ }
      update({ preference: value });
    },
    turn({ text, attached }: { text: string; attached: boolean }) {
      const watch = attached && foreground() && snapshot.preference !== 'background' && !/\bdo (?:this|it) in (?:the )?background\b/i.test(text);
      stop({ status: watch ? 'Working on screen' : 'Working in background' });
      const current = screen();
      const surface = [...surfaces.values()].find(surface => bindingFor(surface)?.page === current?.page && bindingFor(surface)?.tab === current?.tab);
      return { watch, screen: current ? { ...current, ...surface?.screen() } : undefined };
    },
    execute, stop, end, background() { offer?.({ accepted: true }); },
    resume() { if (snapshot.status === 'Watch paused') update({ status: 'Working on screen' }); },
    watched({ name }: { name: string }) { return sequence?.call.name === name; },
    submit(input: { name: string; value: ToolCall['input']; work(required: { operationId: string; continuation: Continuation }): Promise<void> }): boolean {
      const { permit, call } = sequence ?? {};
      if (!sequence || !call || !permit || permit.task || !live(sequence)) return false;
      if (call.name !== input.name || !sameWatchInput({ left: input.value, right: call.input })) return false;
      permit.task = input.work({ operationId: call.operationId, continuation: permit.continuation });
      return true;
    },
    decided({ operationId, status }: { operationId: string; status: Status }) {
      if (sequence?.call.operationId === operationId) stop({ status });
    },
    dispose() {
      stop({}); observer.disconnect(); surfaces.clear(); disposeScreen();
      doc.removeEventListener('pointerdown', interrupted, true); doc.removeEventListener('keydown', interrupted, true);
      doc.removeEventListener('input', userInput, true);
      doc.defaultView?.removeEventListener('blur', lostFocus);
    },
  };
}

export function useWatchState({ watch }: { watch?: WatchMode }): Snapshot {
  return usePortSnapshot(watch ?? idle);
}

/** Owning UI supplies the same serializer its native action uses. Keep the registration stable. */
export function useWatchSurface(input: Surface & { watch?: WatchMode }): ConfirmationCard | null {
  const current = useRef(input);
  useLayoutEffect(() => { current.current = input; });
  const { watch, name } = input;
  useLayoutEffect(() => watch?.register({ name, inspect: input => current.current.inspect(input),
    dirty: () => current.current.dirty(), prepare: () => current.current.prepare?.(), screen: () => current.current.screen() }), [watch, name]);
  const { card } = useWatchState({ watch });
  return watch?.watched({ name }) ? card : null;
}
