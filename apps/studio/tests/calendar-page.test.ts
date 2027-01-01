/** @vitest-environment jsdom */
import { createElement } from 'react';
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { CalendarPage as CalendarPageData, Outcome } from '@open-marketing/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { Shell } from '../src/app/shell/Shell.js';
import { SOON_TARGETS } from '../src/shared/navigation/index.js';
import { CalendarPage, createBrowserCalendarHost } from '../src/pages/calendar/index.js';
import type { StudioCalendarHost } from '../src/pages/calendar/index.js';
import { calendarInvoke, calendarRefusal, calendarWrites } from '../src/pages/calendar/model/calendar.js';
import type { CalendarChat } from '../src/pages/calendar/model/calendar.hooks.js';
import { createSampleStudioApi, createStudioToolOperations } from '../src/shared/api/index.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testRuntime } from './support/runtime.js';
import { testStudio } from './support/studio.js';
import { settledWrites } from '../src/shared/api/plugin-page.js';
import { currentRoute } from '../src/shared/ui/route-location.js';

afterEach(cleanup);

const page: CalendarPageData = {
  html: '<section class="jini-calendar" aria-label="Calendar" data-view="month"></section>',
  assets: ['/api/addons/v1/calendar-assets/ui/calendar.css', '/api/addons/v1/calendar-assets/ui/calendar.js'],
};

it('maps OM failures onto the refusal codes the plugin page knows, letting a named code win', () => {
  expect(calendarRefusal({ error: { code: 'invalid_input', message: 'Event overlaps (OVERLAP)', retryable: false } })).toEqual({ error: 'OVERLAP' });
  expect(calendarRefusal({ error: { code: 'invalid_input', message: 'Event not found', retryable: false } })).toEqual({ error: 'NOT_FOUND' });
  expect(calendarRefusal({ error: { code: 'conflict', message: 'Busy', retryable: true } })).toEqual({ error: 'CHANGED' });
  expect(calendarRefusal({ error: { code: 'cancelled', message: 'Stopped', retryable: false } })).toEqual({ error: 'ABORTED' });
  expect(calendarRefusal({ error: { code: 'protocol_mismatch', message: 'Boom', retryable: false } })).toEqual({ error: 'CALENDAR_UNAVAILABLE' });
});

it('forwards only Calendar tools from the positional plugin callback', async () => {
  const { runtime } = testRuntime();
  const toolOperations = createStudioToolOperations();
  const run = vi.spyOn(toolOperations, 'run').mockResolvedValue({ ok: true, value: { events: [] } });
  const api = { ...createSampleStudioApi({ runtime }), toolOperations };
  const invoke = calendarInvoke({ api, runtime, signal: new AbortController().signal });
  try {
    const input = { limit: 10 };
    await expect(invoke('calendar_list_events', input)).resolves.toEqual({ events: [] });
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ name: 'om_calendar_list_events', input }));
    await expect(invoke('campaign_create', input)).resolves.toEqual({ error: 'CALENDAR_UNAVAILABLE' });
    expect(run).toHaveBeenCalledTimes(1);
  } finally { toolOperations.dispose(); }
});

it('counts each completed calendar write once and never a read or an unfinished call', () => {
  const tools = [
    { operationId: 'a', name: 'om_calendar_create_event', status: 'completed' },
    { operationId: 'b', name: 'om_calendar_list_events', status: 'completed' },
    { operationId: 'c', name: 'mcp__om__om_calendar_update_event', status: 'running' },
    { operationId: 'd', name: 'om_campaign_create', status: 'completed' },
  ];
  const first = settledWrites({ changes: calendarWrites, tools, seen: new Set() });
  expect(first).toEqual({ seen: new Set(['a']), changed: true });
  expect(settledWrites({ changes: calendarWrites, tools, seen: first.seen }).changed).toBe(false);
  const done = tools.map(tool => tool.operationId === 'c' ? { ...tool, status: 'completed' } : tool);
  expect(settledWrites({ changes: calendarWrites, tools: done, seen: first.seen })).toEqual({ seen: new Set(['a', 'c']), changed: true });
});

it('opens Calendar as a real page, not a Soon placeholder, and sends the owner to Agent Plugins when it is off', async () => {
  expect(SOON_TARGETS.has('/calendar')).toBe(false);
  const host = testStudio({ hashRoutes: true });
  vi.spyOn(host.props.api.addons!, 'list').mockResolvedValue({ ok: true, value: { cursor: null, items: [
    { kind: 'agent-plugin', id: 'calendar', name: 'Calendar', enabled: false, description: '', version: '1', revision: '1' },
  ] } });
  try {
    const user = userEvent.setup();
    render(createElement(Shell, host.props));
    await user.click(await screen.findByRole('link', { name: 'Calendar' }));
    expect(currentRoute()).toBe('#/calendar');
    const main = screen.getByRole('main', { name: 'Workspace canvas' });
    const note = await within(main).findByRole('note');
    expect(note.textContent).toContain('Turn on the Calendar agent plugin to plan posts here.');
    expect(note.textContent).not.toContain('unavailable');
    expect(within(note).getByRole('link', { name: 'Open Agent Plugins' }).getAttribute('href')).toBe('#/addons/agent-plugins');
    expect(main.querySelector('[data-planned-sketch]')).toBeNull();
  } finally { host.dispose(); }
});

function fakeChat() {
  let tools: { operationId: string; name: string; status: string }[] = [{ operationId: 'old', name: 'om_calendar_create_event', status: 'completed' }];
  const listeners = new Set<() => void>();
  const chat: CalendarChat = { getSnapshot: () => ({ tools }), subscribe: ({ listener }) => { listeners.add(listener); return () => listeners.delete(listener); } };
  return { chat, listeners, emit({ next }: { next: typeof tools }) { tools = next; for (const listener of listeners) listener(); } };
}

it('mounts the plugin fragment, refreshes it when a chat write completes, and tears everything down on leave', async () => {
  const { runtime } = testRuntime();
  const api = { ...createSampleStudioApi({ runtime }), calendarPage: vi.fn(async (): Promise<Outcome<CalendarPageData>> => ({ ok: true, value: page })) };
  const mounted = { ready: Promise.resolve(), refresh: vi.fn(async () => undefined), destroy: vi.fn() };
  const mountCalendar = vi.fn(() => mounted);
  const removeStylesheet = vi.fn();
  const calendarHost: StudioCalendarHost = {
    render: ({ container, html }) => { container.innerHTML = html; return container.querySelector<HTMLElement>('section.jini-calendar') ?? undefined; },
    loadStylesheet: vi.fn(async () => removeStylesheet),
    importModule: vi.fn(async () => ({ mountCalendar })),
  };
  const { chat, listeners, emit } = fakeChat();
  const view = render(createElement(CalendarPage, { api, runtime, session: chat, host: calendarHost }));
  await waitFor(() => expect(mountCalendar).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
  expect(calendarHost.loadStylesheet).toHaveBeenCalledWith(expect.objectContaining({ path: page.assets[0] }));
  expect(calendarHost.importModule).toHaveBeenCalledWith({ path: page.assets[1] });
  const [[target, options]] = mountCalendar.mock.calls as unknown as [[{ root: HTMLElement }, { locale?: string }]];
  expect(target.root.getAttribute('aria-label')).toBe('Calendar');
  expect(options).toEqual({ locale: 'en' });
  expect(mounted.refresh).not.toHaveBeenCalled();
  act(() => emit({ next: [...chat.getSnapshot().tools, { operationId: 'new', name: 'om_calendar_list_events', status: 'completed' }] }));
  expect(mounted.refresh).not.toHaveBeenCalled();
  act(() => emit({ next: [...chat.getSnapshot().tools, { operationId: 'write', name: 'om_calendar_update_event', status: 'completed' }] }));
  expect(mounted.refresh).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(mounted.destroy).toHaveBeenCalledTimes(1);
  expect(removeStylesheet).toHaveBeenCalledTimes(1);
  expect(listeners.size).toBe(0);
});

it('logs the server error code instead of showing it when the plugin is installed but its page fails', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { runtime } = testRuntime();
  const api = { ...createSampleStudioApi({ runtime }), calendarPage: async (): Promise<Outcome<CalendarPageData>> => ({ ok: false, error: { code: 'protocol_mismatch', message: 'Calendar store unreadable', retryable: false } }) };
  const calendarHost: StudioCalendarHost = { render: () => undefined, loadStylesheet: vi.fn(), importModule: vi.fn() };
  render(createElement(CalendarPage, { api, runtime, session: fakeChat().chat, host: calendarHost }));
  const note = await screen.findByRole('note');
  expect(note.textContent).toContain('The calendar could not open.');
  expect(note.textContent).toBe('The calendar could not open.Try again');
  await waitFor(() => expect(warn).toHaveBeenCalledWith('A plugin page did not open.', 'protocol_mismatch', 'Calendar store unreadable'));
  expect(within(note).queryByRole('link')).toBeNull();
  expect(calendarHost.importModule).not.toHaveBeenCalled();
  warn.mockRestore();
});

it('says a slow server is slow and reads the page again on Try again', async () => {
  const { runtime } = testRuntime();
  const calendarPage = vi.fn<() => Promise<Outcome<CalendarPageData>>>()
    .mockResolvedValueOnce({ ok: false, error: { code: 'expired', message: 'Server response unavailable', retryable: true } })
    .mockResolvedValue({ ok: false, error: { code: 'protocol_mismatch', message: 'Second read', retryable: false } });
  const calendarHost: StudioCalendarHost = { render: () => undefined, loadStylesheet: vi.fn(), importModule: vi.fn() };
  render(createElement(CalendarPage, { runtime, api: { ...createSampleStudioApi({ runtime }), calendarPage }, session: fakeChat().chat, host: calendarHost }));
  const note = await screen.findByRole('note');
  expect(note.textContent).toContain('The calendar is taking longer than usual.');
  expect(within(note).queryByRole('link', { name: 'Open Agent Plugins' })).toBeNull();
  await userEvent.setup().click(within(note).getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(screen.getByRole('note').textContent).toContain('The calendar could not open.'));
  expect(calendarPage).toHaveBeenCalledTimes(2);
});

it('recovers a transient Calendar page failure after progressively longer waits', async () => {
  const { runtime, advance, pending } = testRuntime();
  const calendarPage = vi.fn<() => Promise<Outcome<CalendarPageData>>>()
    .mockResolvedValueOnce({ ok: false, error: { code: 'expired', message: 'Slow response', retryable: true } })
    .mockResolvedValue({ ok: true, value: page });
  const destroy = vi.fn();
  const ready = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(false).mockResolvedValue(true);
  const calendarHost: StudioCalendarHost = {
    render: ({ container }) => container,
    loadStylesheet: async () => () => undefined,
    importModule: async () => ({ mountCalendar: () => ({ ready: ready(), destroy, refresh: vi.fn() }) }),
  };
  render(createElement(CalendarPage, { runtime, api: { ...createSampleStudioApi({ runtime }), calendarPage }, session: fakeChat().chat, host: calendarHost }));
  expect(within(await screen.findByRole('note')).getByRole('button', { name: 'Try again' })).toBeTruthy();
  // An effect schedules each retry, after the note renders: advancing sooner would fire nothing.
  await waitFor(() => expect(pending()).toBe(1));
  await act(async () => advance({ ms: 1000 }));
  expect(calendarPage).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(pending()).toBe(1));
  await act(async () => advance({ ms: 1999 }));
  expect(calendarPage).toHaveBeenCalledTimes(2);
  await act(async () => advance({ ms: 1 }));
  expect(calendarPage).toHaveBeenCalledTimes(3);
  expect(destroy).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('note')).toBeNull();
  expect(pending()).toBe(0);
});

it('loads plugin assets by absolute URL so the dev server cannot add a query the asset route refuses', async () => {
  const { runtime } = testRuntime();
  const importModule = vi.fn(async () => ({ mountCalendar: () => undefined }));
  const host = createBrowserCalendarHost({ document, runtime, baseUrl: 'http://127.0.0.1:4310', importModule });
  await host.importModule({ path: page.assets[1] });
  expect(importModule).toHaveBeenCalledWith({ url: 'http://127.0.0.1:4310/api/addons/v1/calendar-assets/ui/calendar.js' });
  await expect(createBrowserCalendarHost({ document, runtime, baseUrl: 'http://127.0.0.1:4310', importModule: async () => ({}) }).importModule({ path: page.assets[1] }))
    .rejects.toThrow('does not export mountCalendar');
  const container = document.createElement('div');
  const root = host.render({ container, html: page.html + '<img src="x" onerror="globalThis.hit = 1">' });
  expect(root?.dataset.view).toBe('month');
  const loading = host.loadStylesheet({ path: page.assets[0], signal: new AbortController().signal });
  const link = document.head.querySelector<HTMLLinkElement>('link[href="http://127.0.0.1:4310/api/addons/v1/calendar-assets/ui/calendar.css"]');
  expect(link).not.toBeNull();
  link?.dispatchEvent(new Event('load'));
  (await loading)();
  expect(link?.isConnected).toBe(false);
});

it("mounts the calendar in the owner's configured time zone, not the browser's", async () => {
  const { runtime } = testRuntime();
  const api = { ...createSampleStudioApi({ runtime }), calendarPage: async (): Promise<Outcome<CalendarPageData>> => ({ ok: true, value: { ...page, timeZone: 'America/Los_Angeles' } }) };
  const mountCalendar = vi.fn(() => ({ ready: Promise.resolve(), refresh: vi.fn(async () => undefined), destroy: vi.fn() }));
  const calendarHost: StudioCalendarHost = {
    render: ({ container, html }) => { container.innerHTML = html; return container.querySelector<HTMLElement>('section.jini-calendar') ?? undefined; },
    loadStylesheet: vi.fn(async () => () => {}), importModule: vi.fn(async () => ({ mountCalendar })),
  };
  render(createElement(CalendarPage, { api, runtime, session: fakeChat().chat, host: calendarHost }));
  await waitFor(() => expect(mountCalendar).toHaveBeenCalledTimes(1));
  expect((mountCalendar.mock.calls as unknown as [[unknown, { timeZone?: string }]])[0][1].timeZone).toBe('America/Los_Angeles');
});

it('retries a failed Calendar module without telling the owner to enable it', async () => {
  const { runtime } = testRuntime();
  const api = { ...createSampleStudioApi({ runtime }), calendarPage: async () => ({ ok: true as const, value: page }) };
  const mountCalendar = vi.fn(() => ({ ready: Promise.resolve(true), destroy: vi.fn(), refresh: vi.fn() }));
  const host: StudioCalendarHost = {
    render: ({ container }) => container, loadStylesheet: async () => () => undefined,
    importModule: vi.fn(async () => ({ mountCalendar })).mockRejectedValueOnce(new Error('Missing module')),
  };
  render(createElement(CalendarPage, { runtime, api, session: fakeChat().chat, host }));
  const note = await screen.findByRole('note');
  expect(note.textContent).toBe('The calendar could not open.Try again');
  expect(within(note).queryByRole('link')).toBeNull();
  await userEvent.setup().click(within(note).getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(mountCalendar).toHaveBeenCalledOnce());
});

it('does not infer Calendar activation from an unavailable page response', async () => {
  const { runtime } = testRuntime();
  render(createElement(CalendarPage, { runtime, api: createSampleStudioApi({ runtime }), session: fakeChat().chat }));
  expect((await screen.findByRole('note')).textContent).toBe('The calendar could not open.Try again');
});
