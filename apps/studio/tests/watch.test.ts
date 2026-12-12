/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { watchMessageSchema, type ToolCall, type WatchMessage } from '@open-marketing/contracts';
import { sameWatchInput, useWatchState, useWatchSurface } from '../src/features/chat-run/model/watch.js';
import { sampleCards } from '../src/shared/api/sample-data.js';
import { binding, mode, watchToken } from './support/watch-mode.js';

const call: ToolCall = { name: 'om_media_trash', operationId: 'media-op', input: { assetId: 'photo-one' } };
const offer: WatchMessage = { phase: 'offer', runId: binding.runId };
const submit: WatchMessage = { phase: 'submit', runId: binding.runId, operationId: call.operationId };
const disposals: (() => void)[] = [];

function setup(input: Parameters<typeof mode>[0] = {}) {
  const fixture = mode(input);
  disposals.push(fixture.dispose);
  const { canvas, watch } = fixture;
  canvas.insertAdjacentHTML('beforeend', '<article data-jini-part="media.card" data-media-id="photo-one">'
    + '<img data-jini-part="media.preview" data-agent-element="photo-preview">'
    + '<button aria-haspopup="menu" aria-controls="photo-menu">Options</button>'
    + '<div id="photo-menu"><button data-om-media-action="trash">Trash</button></div></article>'
    + '<article data-agent-element="approval-card-media-card"></article><input>');
  const inspect = vi.fn<Parameters<typeof watch.register>[0]['inspect']>(() => call.input);
  const prepare = vi.fn();
  const surface = { name: call.name, inspect, prepare, dirty: () => false, screen: () => ({}) };
  const unregister = watch.register(surface);
  return { ...fixture, inspect, prepare, surface, unregister };
}

afterEach(() => {
  cleanup();
  for (const dispose of disposals.splice(0).reverse()) dispose();
  vi.restoreAllMocks();
});

async function ready({ stage }: ReturnType<typeof setup>) {
  const { pending } = await stage({ call });
  expect(await pending).toBe('ready');
}

function review({ host }: ReturnType<typeof setup>): Extract<WatchMessage, { phase: 'review' }> {
  const input = watchMessageSchema.parse({ phase: 'review', runId: binding.runId,
    card: { ...sampleCards({ clock: host.runtime.clock })[0], cardId: 'media-card', operationId: call.operationId,
      classification: 'write', allowedChoices: ['allow', 'cancel'], arguments: { tool: call.name, input: call.input } } });
  if (input.phase !== 'review') throw new Error('Expected a review message');
  return input;
}

it('compares equal, distinct and nested inputs and rejects cyclic inputs', () => {
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  expect(sameWatchInput({ left: { id: 'a' }, right: { id: 'a' } })).toBe(true);
  expect(sameWatchInput({ left: { id: 'a' }, right: { id: 'b' } })).toBe(false);
  expect(sameWatchInput({ left: { data: { a: [1, 2], b: true } }, right: { data: { b: true, a: [1, 2] } } })).toBe(true);
  expect(sameWatchInput({ left: { data: [1, 2] }, right: { data: [2, 1] } })).toBe(false);
  expect(sameWatchInput({ left: cyclic, right: cyclic })).toBe(false);
});

it.each([
  { label: 'an unparsable message', input: { phase: 'stage' } },
  { label: 'a foreign run', input: { ...offer, runId: 'other-run' } },
  { label: 'an unbound tool', input: { phase: 'stage', runId: binding.runId, call: { ...call, name: 'om_media_get' } } },
])('leaves $label unsent without opening the surface', async ({ input }) => {
  const f = setup();
  expect(await f.watch.execute({ input })).toBe('unsent');
  expect(f.watch.getSnapshot()).toStrictEqual({ preference: 'auto', status: '', card: null });
  expect(f.inspect).not.toHaveBeenCalled();
  expect(f.page.driver.navigate).not.toHaveBeenCalled();
});

it('takes a background offer immediately in auto mode', async () => {
  const { watch, host } = setup();
  expect(await watch.execute({ input: offer })).toBe('background');
  expect(watch.getSnapshot().status).toBe('Working in background');
  expect(host.pending()).toBe(0);
});

it('waits for the owner to accept a background offer in prefer-watch mode', async () => {
  const { watch, host } = setup();
  watch.preference({ value: 'watch' });
  const pending = watch.execute({ input: offer });
  expect(watch.getSnapshot().status).toBe('This action is available in background.');
  watch.background();
  expect(await pending).toBe('background');
  expect(watch.getSnapshot().status).toBe('Working in background');
  expect(host.pending()).toBe(0);
});

it('expires an unanswered background offer at 11 seconds', async () => {
  const { watch, host } = setup();
  watch.preference({ value: 'watch' });
  const pending = watch.execute({ input: offer });
  host.advance({ ms: 10999 });
  expect(watch.getSnapshot().status).toBe('This action is available in background.');
  host.advance({ ms: 1 });
  expect(await pending).toBe('unsent');
  expect(watch.getSnapshot().status).toBe('Unsent');
  expect(host.pending()).toBe(0);
});

it('stages in the background when Studio is hidden without inspecting or navigating', async () => {
  const f = setup();
  f.visibility.mockReturnValue('hidden');
  const { pending } = await f.stage({ call });
  expect(await pending).toBe('background');
  expect(f.watch.getSnapshot().status).toBe('Working in background');
  expect(f.inspect).not.toHaveBeenCalled();
  expect(f.page.driver.navigate).not.toHaveBeenCalled();
});

it('stages only one sequence and inspects the projected and current form before reporting ready', async () => {
  const f = setup();
  await ready(f);
  const { pending } = await f.stage({ call: { ...call, operationId: 'another-op' } });
  expect(await pending).toBe('background');
  expect(f.watch.getSnapshot()).toStrictEqual({ status: 'Working on screen', preference: 'auto', card: null, destination: 'Library' });
  expect(f.inspect.mock.calls).toStrictEqual([[{ call, projected: true }], [{ call, projected: true }], [{ call }]]);
  expect(f.prepare).toHaveBeenCalledTimes(1);
  expect(f.page.driver.highlight).toHaveBeenCalledExactlyOnceWith({ handle: 'photo-preview', durationMs: 3000 });
  expect(f.watch.watched({ name: call.name })).toBe(true);
  expect(f.watch.watched({ name: 'om_brand_save_draft' })).toBe(false);
});

it('navigates to the bound page and activates its tab before inspection', async () => {
  const f = setup();
  const tab = f.canvas.querySelector('[role="tab"]');
  if (!tab) throw new Error('Missing library tab');
  f.canvas.dataset.agentPage = 'campaigns';
  tab.setAttribute('aria-selected', 'false');
  f.page.driver.navigate.mockImplementation(async () => { f.canvas.dataset.agentPage = 'media-library'; });
  f.page.driver.click.mockImplementation(async () => { tab.setAttribute('aria-selected', 'true'); });
  await ready(f);
  expect(f.page.driver.navigate).toHaveBeenCalledExactlyOnceWith({ page: 'media-library' });
  expect(f.page.driver.click).toHaveBeenCalledExactlyOnceWith({ handle: 'media-library-tab-library' });
  expect(f.inspect.mock.calls.at(-1)).toStrictEqual([{ call }]);
});

it('allows one exact submit through the native control and waits for its work', async () => {
  const f = setup();
  const workDone = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const work = vi.fn(() => { entered.resolve(); return workDone.promise; });
  const result = vi.fn();
  await ready(f);
  expect(f.watch.submit({ name: call.name, value: call.input, work })).toBe(false);
  f.canvas.querySelector('[data-om-media-action="trash"]')?.addEventListener('click', () => {
    result(f.watch.submit({ name: 'om_brand_save_draft', value: call.input, work }));
    result(f.watch.submit({ name: call.name, value: { assetId: 'different' }, work }));
    result(f.watch.submit({ name: call.name, value: call.input, work }));
    result(f.watch.submit({ name: call.name, value: call.input, work }));
  });
  const finished = vi.fn();
  const pending = f.watch.execute({ input: submit }).then(finished);
  await entered.promise;
  expect(result.mock.calls).toEqual([[false], [false], [true], [false]]);
  expect(work).toHaveBeenCalledExactlyOnceWith({ operationId: call.operationId, continuation: { ...binding, watchToken } });
  expect(finished).not.toHaveBeenCalled();
  workDone.resolve();
  await pending;
  expect(finished).toHaveBeenCalledExactlyOnceWith('submitted');
});

it('rejects continuation for the wrong operation without consuming the staged action', async () => {
  const f = setup();
  await ready(f);
  expect(await f.watch.execute({ input: { ...submit, operationId: 'different' } })).toBe('unsent');
  expect(f.watch.watched({ name: call.name })).toBe(true);
  expect(f.watch.getSnapshot().status).toBe('Working on screen');
});

it('leaves a staged action unsent when there is no frontend bind token', async () => {
  const f = setup({ token: () => undefined });
  const click = vi.fn();
  f.canvas.querySelector('[data-om-media-action="trash"]')?.addEventListener('click', click);
  await ready(f);
  expect(await f.watch.execute({ input: submit })).toBe('unsent');
  expect(f.watch.getSnapshot().status).toBe('Unsent');
  expect(f.watch.watched({ name: call.name })).toBe(false);
  expect(click).not.toHaveBeenCalled();
});

it('falls back to pending review if the current form no longer matches the staged call', async () => {
  const f = setup();
  await ready(f);
  f.inspect.mockReturnValue({ assetId: 'changed-photo' });
  expect(await f.watch.execute({ input: review(f) })).toBe('fallback');
  expect(f.watch.getSnapshot()).toStrictEqual({ status: 'Pending', preference: 'auto', card: null, destination: undefined });
  expect(f.watch.watched({ name: call.name })).toBe(false);
});

it('clears a staged action when the current Studio loses focus', async () => {
  const f = setup();
  await ready(f);
  f.focus.mockReturnValue(false);
  window.dispatchEvent(new Event('blur'));
  expect(f.watch.getSnapshot().status).toBe('Unsent');
  expect(f.watch.watched({ name: call.name })).toBe(false);
  expect(await f.watch.execute({ input: submit })).toBe('unsent');
});

it('drops the preview when the canvas changes and keeps a pending review visible as pending', async () => {
  const f = setup();
  await ready(f);
  const input = review(f);
  expect(await f.watch.execute({ input })).toBe('ready');
  expect(f.watch.getSnapshot()).toMatchObject({ status: 'Pending', card: input.card });
  expect(f.page.driver.highlight).toHaveBeenLastCalledWith({ handle: 'approval-card-media-card', durationMs: 3000 });
  f.canvas.dataset.agentPage = 'campaigns';
  await Promise.resolve();
  expect(f.watch.getSnapshot()).toStrictEqual({ preference: 'auto', status: 'Pending', card: null, destination: undefined });
  expect(f.watch.watched({ name: call.name })).toBe(false);
});

it('ignores synthetic input but stops when the native input listener receives trusted owner input', async () => {
  // jsdom cannot create trusted input. Deliver it at the document listener boundary.
  const listeners = vi.spyOn(document, 'addEventListener');
  const f = setup();
  await ready(f);
  const target = f.canvas.querySelector('input');
  if (!target) throw new Error('Missing owner input field');
  await userEvent.setup().type(target, 'Owner edit');
  expect(target.value).toBe('Owner edit');
  expect(f.watch.getSnapshot().status).toBe('Working on screen');
  const nativeEvent = { type: 'input', target, isTrusted: true } as unknown as Event;
  const listener = listeners.mock.calls.find(([name, , capture]) => name === 'input' && capture === true)?.[1];
  if (typeof listener !== 'function') throw new Error('Native input listener was not installed');
  listener(nativeEvent);
  expect(f.watch.getSnapshot().status).toBe('Unsent');
  expect(f.watch.watched({ name: call.name })).toBe(false);
});

it('resumes a paused sequence and ignores resume when there is no pause', async () => {
  const f = setup();
  f.watch.resume();
  expect(f.watch.getSnapshot().status).toBe('');
  const dirty = vi.fn(() => true);
  f.watch.register({ ...f.surface, dirty });
  const { pending } = await f.stage({ call });
  expect(f.watch.getSnapshot().status).toBe('Watch paused');
  dirty.mockReturnValue(false);
  f.watch.resume();
  expect(f.watch.getSnapshot().status).toBe('Working on screen');
  await f.tick({ ms: 100 });
  expect(await pending).toBe('ready');
});

it('only clears a staged decision for the matching operation', async () => {
  const f = setup();
  await ready(f);
  f.watch.decided({ operationId: 'some-other-op', status: 'Applied' });
  expect(f.watch.getSnapshot().status).toBe('Working on screen');
  f.watch.decided({ operationId: call.operationId, status: 'Applied' });
  expect(f.watch.getSnapshot()).toStrictEqual({ status: 'Applied', preference: 'auto', destination: undefined, card: null });
  expect(f.watch.watched({ name: call.name })).toBe(false);
});

it('keeps the outcome unknown when a submitted write has no final result at end', async () => {
  const f = setup();
  await ready(f);
  f.canvas.querySelector('[data-om-media-action="trash"]')?.addEventListener('click', () => {
    f.watch.submit({ name: call.name, value: call.input, work: async () => {} });
  });
  expect(await f.watch.execute({ input: submit })).toBe('submitted');
  f.watch.end();
  expect(f.watch.getSnapshot().status).toBe('Outcome unknown');
});

it('clears a review from watch mode at end and invalidates its continuation', async () => {
  const f = setup();
  await ready(f);
  expect(await f.watch.execute({ input: review(f) })).toBe('ready');
  f.watch.end();
  expect(f.watch.getSnapshot()).toStrictEqual({ status: '', preference: 'auto', card: null, destination: undefined });
  expect(await f.watch.execute({ input: submit })).toBe('unsent');
});

it('leaves the stage unsent when the page driver fails before any review or submission', async () => {
  const f = setup();
  f.page.driver.scrollTo.mockRejectedValueOnce(new Error('Page driver failed'));
  const { pending } = await f.stage({ call });
  expect(await pending).toBe('unsent');
  expect(f.watch.getSnapshot()).toStrictEqual({ status: 'Unsent', preference: 'auto', card: null, destination: undefined });
  expect(f.watch.watched({ name: call.name })).toBe(false);
});

it('preserves pending status when a page driver fails after receiving a review card', async () => {
  const f = setup();
  await ready(f);
  f.page.driver.highlight.mockRejectedValueOnce(new Error('Page driver failed'));
  expect(await f.watch.execute({ input: review(f) })).toBe('unsent');
  expect(f.watch.getSnapshot()).toStrictEqual({ status: 'Pending', preference: 'auto', destination: undefined, card: null });
  expect(f.watch.watched({ name: call.name })).toBe(false);
});

it('stops an offer immediately and removes surface and document registrations on dispose', async () => {
  const removed = vi.spyOn(document, 'removeEventListener');
  const blur = vi.spyOn(window, 'removeEventListener');
  const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
  const f = setup();
  f.watch.preference({ value: 'watch' });
  const pending = f.watch.execute({ input: offer });
  f.watch.stop({ status: 'Unsent' });
  expect(await pending).toBe('unsent');
  expect(f.watch.getSnapshot().status).toBe('Unsent');
  expect(f.host.pending()).toBe(0);
  const active = f.watch.execute({ input: { phase: 'stage', runId: binding.runId, call } });
  expect(f.host.pending()).toBe(1);
  f.watch.dispose();
  expect(await active).toBe('unsent');
  expect(f.host.pending()).toBe(0);
  expect(f.watch.getSnapshot()).toStrictEqual({ status: '', preference: 'watch', card: null, destination: undefined });
  expect(f.watch.watched({ name: call.name })).toBe(false);
  expect(removed.mock.calls.filter(([, , capture]) => capture === true).map(([type]) => type)).toEqual(['pointerdown', 'keydown', 'input']);
  expect(blur.mock.calls.map(([type]) => type)).toContain('blur');
  expect(disconnect).toHaveBeenCalledTimes(1);
  expect(f.page.clearHighlight).toHaveBeenCalledTimes(2);
});

it.each([
  { text: 'Please DO THIS in the background.', attached: true, hidden: false, preference: 'watch', expected: false },
  { text: 'Do it in background, please.', attached: true, hidden: false, preference: 'auto', expected: false },
  { text: 'Do this with the background image.', attached: true, hidden: false, preference: 'auto', expected: true },
  { text: 'Redo it in the background.', attached: true, hidden: false, preference: 'auto', expected: true },
  { text: 'Use watch.', attached: false, hidden: false, preference: 'auto', expected: false },
  { text: 'Use watch.', attached: true, hidden: true, preference: 'watch', expected: false },
  { text: 'Use watch.', attached: true, hidden: false, preference: 'background', expected: false },
] as const)('chooses watch=$expected for "$text" with $preference preference, attached=$attached, hidden=$hidden', input => {
  const f = setup();
  f.watch.preference({ value: input.preference });
  if (input.hidden) f.visibility.mockReturnValue('hidden');
  expect(f.watch.turn(input)).toStrictEqual({ watch: input.expected,
    screen: { page: 'media-library', activeTab: 'library', tab: 'library', selection: undefined } });
  expect(f.watch.getSnapshot().status).toBe(input.expected ? 'Working on screen' : 'Working in background');
});

it('loads a stored preference and writes changes through the same key', () => {
  const values = new Map([['om.watch.preference', 'background']]);
  const storage: Pick<Storage, 'getItem' | 'setItem'> = {
    getItem(key) { return values.get(key) ?? null; },
    setItem: values.set.bind(values),
  };
  const { watch } = setup({ storage });
  expect(watch.getSnapshot().preference).toBe('background');
  watch.preference({ value: 'watch' });
  expect([...values]).toEqual([['om.watch.preference', 'watch']]);
  expect(watch.getSnapshot().preference).toBe('watch');
});

it('defaults to auto when storage throws and still applies local preference changes', () => {
  const blocked = () => { throw new Error('Storage blocked'); };
  const { watch } = setup({ storage: { getItem: blocked, setItem: blocked } });
  expect(watch.getSnapshot().preference).toBe('auto');
  watch.preference({ value: 'background' });
  expect(watch.getSnapshot().preference).toBe('background');
});

it('subscribes to watch status and exposes a review only to its owning surface', async () => {
  const f = setup();
  f.unregister();
  const { result, rerender } = renderHook(({ own }: { own: boolean }) => ({
    card: useWatchSurface({ ...f.surface, watch: f.watch, name: own ? call.name : 'om_brand_save_draft' }),
    status: useWatchState({ watch: f.watch }).status,
    idleStatus: useWatchState({}).status,
  }), { initialProps: { own: true } });
  expect(result.current).toEqual({ card: null, status: '', idleStatus: '' });
  const input = review(f);
  await act(async () => {
    await ready(f);
    expect(await f.watch.execute({ input })).toBe('ready');
  });
  expect(result.current).toEqual({ card: input.card, status: 'Pending', idleStatus: '' });
  rerender({ own: false });
  expect(result.current).toEqual({ card: null, status: 'Pending', idleStatus: '' });
});
