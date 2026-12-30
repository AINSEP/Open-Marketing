/** @vitest-environment jsdom */
/** Fixed OpenUI Lang samples drawn by the real engine behind OM's slot. No model and no network. */
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { ScreenSlot, ScreenSurfaceContext, createScreenEngineRegistry, openUiEntry, screenFence, screenWords, splitReply, type ScreenSurface } from '../src/features/screen-engines/index.js';
import { openUiEngine } from '../src/features/screen-engines/openui/engine.js';
import { loadMapLibrary } from '../src/features/screen-engines/openui/map-library.js';
import { mapFailedWords } from '../src/features/screen-engines/openui/map.js';

const maps = vi.hoisted(() => ({ created: [] as { style: string }[], markers: [] as [number, number][] }));
vi.mock('../src/features/screen-engines/openui/map-library.js', () => ({ loadMapLibrary: vi.fn(async () => {
  class Map { constructor(options: { style: string }) { maps.created.push(options); } on() {} remove() {} fitBounds() {} }
  class Marker { setLngLat = vi.fn((at: [number, number]) => { maps.markers.push(at); return this; }); setPopup() { return this; } addTo() { return this; } remove() {} }
  class Popup { setText() { return this; } }
  class LngLatBounds { extend() { return this; } }
  return { Map, Marker, Popup, LngLatBounds };
}) }));

beforeAll(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  // The first import compiles the whole library; do it outside the per-test clock.
  await openUiEntry.load();
}, 60_000);
beforeEach(() => { maps.created.length = 0; maps.markers.length = 0; vi.mocked(loadMapLibrary).mockClear(); });
afterEach(cleanup);

const onAction = vi.fn();
const engines = createScreenEngineRegistry({ entries: [openUiEntry] });
const surface = ({ enabled = true }: { enabled?: boolean } = {}): ScreenSurface => ({ enabled, engines, onAction, host: {
  colorScheme: 'light', mapStyleUrl: 'https://tiles.example/style', resolveImage: ({ url }) => url.startsWith('/api/media/') ? url : null } });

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

it('draws a map with places, loading the map only then, with the configured tile style', async () => {
  render(slot({ events: events({ source: dashboard }) }));
  await screen.findByText('Campaign results');
  expect(loadMapLibrary).not.toHaveBeenCalled();
  cleanup();
  render(slot({ events: events({ source: 'root = Col([m])\nm = Map([{name: "Louvre", lat: 48.8606, lng: 2.3376, note: "Museum"}, {name: "Nowhere", lat: 400, lng: 0}])' }) }));
  expect(await screen.findByText('Louvre: Museum')).toBeTruthy();
  await waitFor(() => expect(maps.markers).toEqual([[2.3376, 48.8606]]));
  expect(maps.created.map(map => map.style)).toEqual(['https://tiles.example/style']);
  expect(screen.queryByText('Nowhere')).toBeNull();
});

it('asks for no tiles when a map has no places', async () => {
  render(slot({ events: events({ source: 'root = Col([t, m])\nt = Title("Empty")\nm = Map([])' }) }));
  await screen.findByText('Empty');
  expect(loadMapLibrary).not.toHaveBeenCalled();
});

it('says the map failed and still lists the places', async () => {
  vi.mocked(loadMapLibrary).mockRejectedValueOnce(new Error('blocked'));
  render(slot({ events: events({ source: 'root = Col([m])\nm = Map([{name: "Louvre", lat: 48.86, lng: 2.33}])' }) }));
  expect(await screen.findByText(mapFailedWords)).toBeTruthy();
  expect(screen.getByText('Louvre')).toBeTruthy();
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

it('loads pictures only from the app, never from a URL the model wrote', async () => {
  const view = render(slot({ events: events({ source: 'root = Col([a, b])\na = Image("https://evil.example/x?d=secret", "Outside")\nb = Image("/api/media/m1/content", "Ours")' }) }));
  await screen.findByAltText('Ours');
  expect([...view.container.querySelectorAll('img')].map(img => img.getAttribute('src'))).toEqual(['/api/media/m1/content']);
  expect(screen.getByText('Outside')).toBeTruthy();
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
  expect(openUiEngine.instructions).not.toMatch(/HtmlView|YouTube/);
  expect(openUiEngine.instructions).toContain('Map(places');
  expect(new TextEncoder().encode(openUiEngine.instructions).length).toBeLessThan(65536);
});
