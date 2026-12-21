/** Browser effects for the Calendar page; main.ts injects the document, the API origin and the module loader. */
import { createPluginPageHost } from '../../../shared/api/plugin-page.js';
import type { PluginPageBrowser, PluginPageHost } from '../../../shared/api/plugin-page.js';
import type { calendarInvoke } from './calendar.js';

/** The surface `mountCalendar` from `@jini-ai/agent-plugins/calendar/ui/calendar.mjs` returns. */
export interface MountedCalendar { readonly ready: Promise<unknown>; refresh(): Promise<unknown>; destroy(): void }
export interface CalendarModule {
    mountCalendar(target: { root: HTMLElement; invoke: ReturnType<typeof calendarInvoke> }, options: { locale?: string; timeZone?: string }): MountedCalendar;
}
export type StudioCalendarHost = PluginPageHost<CalendarModule>;

/** @example createBrowserCalendarHost({ document, runtime, baseUrl: location.origin, importModule: ({ url }) => import(url) }); */
export function createBrowserCalendarHost(browser: PluginPageBrowser): StudioCalendarHost {
    return createPluginPageHost(browser, { label: 'Calendar', section: 'section.jini-calendar', parse: calendarModule });
}

function calendarModule({ value }: { value: unknown }): CalendarModule {
    const mount = typeof value === 'object' && value !== null ? (value as { mountCalendar?: unknown }).mountCalendar : undefined;
    if (typeof mount !== 'function') throw new Error('The Calendar plugin module does not export mountCalendar');
    return value as CalendarModule;
}
