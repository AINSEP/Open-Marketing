/** @vitest-environment jsdom */
/** Fixed OpenUI Lang samples drawn by the real engine behind OM's slot. No model and no network. */
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { ScreenSlot, ScreenSurfaceContext, type ScreenSurface } from '../src/features/screen-engines/index.js';
import { loadScreenRuntime } from '../src/features/screen-engines/loader.js';
import { createScreenEngineRegistry, openUiEntry } from '../src/features/screen-engines/registry.js';
import { screenFence, splitReply } from '../src/features/screen-engines/reply.js';
import { screenWords } from '../src/features/screen-engines/ScreenSlot.hooks.js';
import { openUiEngine } from '../src/features/screen-engines/openui/engine.js';
import { screenMediaUrl } from '../src/features/screen-engines/media-url.js';
beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  // The first import compiles the whole library; do it outside the per-test clock.
  await Promise.all([openUiEntry.load(), loadScreenRuntime()]);
}, 60_000);
afterEach(cleanup);

const onAction = vi.fn();
const engines = createScreenEngineRegistry({ entries: [openUiEntry] });
const surface = ({ enabled = true }: { enabled?: boolean } = {}): ScreenSurface => ({ enabled, engines, onAction, host: {
  colorScheme: 'light', resolveMedia: screenMediaUrl } });

/** The slot events a reply produces, exactly as the chat builds them. */
const events = ({ source, closed = true, version = '1' }: { source: string; closed?: boolean; version?: string }) =>
  splitReply({ text: screenFence({ id: 'openui', version }) + '\n' + source + (closed ? '\n```' : '') }).filter(piece => piece.kind !== 'text');

const slot = (required: { events: readonly unknown[]; streaming?: boolean; enabled?: boolean }) =>
  createElement(ScreenSurfaceContext.Provider, { value: surface(required) },
    createElement(ScreenSlot, { events: required.events, streaming: required.streaming ?? false }));

const dashboard = `root = Col([title, boxes, chart])
title = Title("Campaign results")
boxes = Grid([a, b], 2)
a = Box([Caption("Spend"), Title("$120")], "col", 2, 4, "surface", "lg", true)
b = Box([Caption("Leads"), Title("31")], "col", 2, 4, "surface", "lg", true)
chart = Chart("bar", [{day: "Mon", leads: 4}, {day: "Tue", leads: 9}], "day", ["leads"])`;

it('draws a dashboard with boxes and a chart, with no error', async () => {
  const view = render(slot({ events: events({ source: dashboard }) }));
  expect(await screen.findByText('Campaign results', undefined, { timeout: 5000 })).toBeTruthy();
  expect(screen.getByText('$120')).toBeTruthy();
  expect(screen.getByText('31')).toBeTruthy();
  await waitFor(() => expect(view.container.querySelector('svg')).toBeTruthy());
  expect(screen.queryByRole('alert')).toBeNull();
});

it('updates a calculator when its controls change, without asking the assistant', async () => {
  render(slot({ events: events({ source: `root = Col([stepper, total])
$guests = 4
stepper = Row([IconButton("minus", @Set($guests, $guests - 1), "Fewer"), IconButton("plus", @Set($guests, $guests + 1), "More")])
total = Title("Total: " + ($guests * 25))` }) }));
  expect(await screen.findByText('Total: 100')).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'More' })); });
  expect(screen.getByText('Total: 125')).toBeTruthy();
  expect(onAction).not.toHaveBeenCalled();
});

it('redraws when a follow-up changes the screen', async () => {
  const view = render(slot({ events: events({ source: 'root = Col([t])\nt = Title("Week one")' }) }));
  await screen.findByText('Week one');
  view.rerender(slot({ events: events({ source: 'root = Col([t, s])\nt = Title("Week two")\ns = Text("Added a note")' }) }));
  expect(await screen.findByText('Week two')).toBeTruthy();
  expect(screen.getByText('Added a note')).toBeTruthy();
  expect(screen.queryByText('Week one')).toBeNull();
});

it('gives the assistant and link actions in OM form', async () => {
  onAction.mockClear();
  render(slot({ events: events({ source: 'root = Col([b, l, m])\nb = Button("Pause it", @ToAssistant("Pause the spring campaign"))\nl = Button("Docs", @OpenUrl("https://example.com/docs"))\nm = Markdown("[site](https://example.com/page)")' }) }));
  fireEvent.click(await screen.findByRole('button', { name: 'Pause it' }));
  fireEvent.click(screen.getByRole('button', { name: 'Docs' }));
  const followed = fireEvent.click(screen.getByRole('link', { name: /site/ }));
  await waitFor(() => expect(onAction).toHaveBeenCalledTimes(3));
  expect(followed).toBe(false);
  expect(onAction.mock.calls.map(([action]) => action)).toEqual([
    { type: 'send_to_assistant', message: 'Pause the spring campaign' },
    { type: 'open_link', url: 'https://example.com/docs' },
    { type: 'open_link', url: 'https://example.com/page' }]);
});

it('shows pictures from the web and the Media library, and nothing from another address', async () => {
  const view = render(slot({ events: events({ source: 'root = Col([a, b, c])\na = Image("https://example.com/photo.jpg", "Web")\nb = Image("/api/media/m1/content", "Ours")\nc = Image("/api/settings", "Inside")' }) }));
  await screen.findByAltText('Ours');
  expect([...view.container.querySelectorAll('img')].map(img => img.getAttribute('src')))
    .toEqual(['https://example.com/photo.jpg', window.location.origin + '/api/media/m1/content']);
  expect(screen.getByRole('img', { name: 'Inside' })).toBeTruthy();
});

it('plays a video file and embeds a YouTube video, also inside a card', async () => {
  const view = render(slot({ events: events({ source: 'root = Col([c, y])\nc = Card([v])\nv = Video("https://example.com/clip.mp4", "Clip")\ny = YouTube("aqz-KE-bpKQ", "Bunny")' }) }));
  await waitFor(() => expect(view.container.querySelector('video')?.getAttribute('src')).toBe('https://example.com/clip.mp4'), { timeout: 5000 });
  expect(view.container.querySelector('video')?.hasAttribute('controls')).toBe(true);
  expect(view.container.querySelector('iframe')?.getAttribute('src')).toBe('https://www.youtube-nocookie.com/embed/aqz-KE-bpKQ');
  expect(screen.queryByRole('alert')).toBeNull();
});

it.each([
  ['a reply that ended inside the fence', { source: 'root = Col([t])\nt = Title("Half")\nmore = Col([', closed: false }, screenWords.cut_off],
  ['a program cut off inside a closed fence', { source: 'root = Col([t' }, screenWords.cut_off],
  ['an empty screen', { source: '' }, screenWords.invalid],
  ['text that is not a program', { source: 'sorry, I cannot' }, screenWords.invalid],
  ['a component that does not exist', { source: 'root = Col([h])\nh = HtmlView("<script></script>")' }, screenWords.invalid],
])('says what went wrong for %s', async (_name, sample, words) => {
  render(slot({ events: events(sample) }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(words), { timeout: 5000 });
  // The message must stay: an early guess that flips would still pass the wait above.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(screen.getByRole('alert').textContent).toBe(words);
});

it('keeps quiet about an unfinished program while it is still streaming', async () => {
  render(slot({ events: events({ source: 'root = Col([t])\nt = Title("Soon")\nx = Col([', closed: false }), streaming: true }));
  await screen.findByText('Soon');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('shows a plain sentence for a saved screen this build cannot draw', () => {
  render(slot({ events: events({ source: 'root = Col([])', version: '99' }) }));
  expect(screen.getByRole('note').textContent).toBe(screenWords.unavailable);
});

it('draws nothing and loads nothing outside the full page or when switched off', () => {
  const load = vi.fn(openUiEntry.load);
  const lazy = createScreenEngineRegistry({ entries: [{ ...openUiEntry, load }] });
  render(createElement(ScreenSurfaceContext.Provider, { value: { ...surface({ enabled: false }), engines: lazy } },
    createElement(ScreenSlot, { events: events({ source: dashboard }), streaming: false })));
  expect(screen.getByRole('note').textContent).toBe(screenWords.off);
  expect(load).not.toHaveBeenCalled();
});

it('tells the model how to fence a screen, and nothing about removed components', () => {
  expect(openUiEngine.instructions).toContain(screenFence(openUiEngine));
  expect(openUiEngine.instructions).not.toContain('HtmlView');
  expect(openUiEngine.instructions).toContain('YouTube(');
  expect(openUiEngine.instructions).toContain('Video(');
  expect(openUiEngine.instructions).toContain('takes the place of the card tools');
  expect(openUiEngine.instructions).not.toContain('Map(places');
  expect(new TextEncoder().encode(openUiEngine.instructions).length).toBeLessThan(65536);
});
