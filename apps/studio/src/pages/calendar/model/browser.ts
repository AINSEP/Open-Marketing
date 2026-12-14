/** Browser effects for the Calendar page; main.ts injects the document, the API origin and the module loader. */
import type { StudioRuntime } from '../../../shared/api/index.js';
import type { calendarInvoke } from './calendar.js';

/** The surface `mountCalendar` from `@jini-ai/agent-plugins/calendar/ui/calendar.mjs` returns. */
export interface MountedCalendar { readonly ready: Promise<unknown>; refresh(): Promise<unknown>; destroy(): void }
export interface CalendarModule {
    mountCalendar(target: { root: HTMLElement; invoke: ReturnType<typeof calendarInvoke> }, options: { locale?: string; timeZone?: string }): MountedCalendar;
}
export interface StudioCalendarHost {
    /** Parse the server-verified fragment inertly into `container`; returns the plugin's root section. */
    render(required: { container: HTMLElement; html: string }): HTMLElement | undefined;
    /** Attach one declared stylesheet; the returned function removes it again. */
    loadStylesheet(required: { path: string; signal: AbortSignal }): Promise<() => void>;
    importModule(required: { path: string }): Promise<CalendarModule>;
}

/**
 * Asset paths are resolved to absolute URLs against the API origin before loading. Vite's dev client
 * appends `?import` to a dynamic import of a root-relative path, and the server's Calendar asset route
 * refuses every query string so one verdict covers exactly the declared files. An absolute URL is
 * imported as written, in dev and in a production build alike.
 * @example createBrowserCalendarHost({ document, runtime, baseUrl: location.origin, importModule: ({ url }) => import(url) });
 */
export function createBrowserCalendarHost(required: {
    document: Document; runtime: StudioRuntime; baseUrl: string; importModule(required: { url: string }): Promise<unknown>;
}): StudioCalendarHost {
    const absolute = ({ path }: { path: string }) => new URL(path, required.baseUrl).href;
    return {
        render: ({ container, html }) => {
            // A template parses without running scripts or loading resources; the server already refused unsafe fragments.
            const template = required.document.createElement('template');
            template.innerHTML = html;
            container.replaceChildren(template.content.cloneNode(true));
            return container.querySelector<HTMLElement>('section.jini-calendar') ?? undefined;
        },
        loadStylesheet: ({ path, signal }) => stylesheet({ ...required, url: absolute({ path }), signal }),
        importModule: async ({ path }) => calendarModule({ value: await required.importModule({ url: absolute({ path }) }) }),
    };
}

function calendarModule({ value }: { value: unknown }): CalendarModule {
    const mount = typeof value === 'object' && value !== null ? (value as { mountCalendar?: unknown }).mountCalendar : undefined;
    if (typeof mount !== 'function') throw new Error('The Calendar plugin module does not export mountCalendar');
    return value as CalendarModule;
}

/** The link and all listeners/timers share one cleanup. */
function stylesheet(required: { document: Document; runtime: StudioRuntime; url: string; signal: AbortSignal }): Promise<() => void> {
    if (required.signal.aborted) return Promise.reject(new Error('Calendar page closed'));
    const link = required.document.createElement('link');
    link.rel = 'stylesheet';
    link.href = required.url;
    return new Promise((resolve, reject) => {
        const release = () => { link.remove(); required.signal.removeEventListener('abort', failed); };
        const finish = () => {
            link.removeEventListener('load', loaded); link.removeEventListener('error', failed);
            required.runtime.timers.cancel({ handle: timer });
        };
        const failed = () => { finish(); release(); reject(new Error('Calendar stylesheet unavailable: ' + required.url)); };
        const loaded = () => { finish(); resolve(release); };
        const timer = required.runtime.timers.schedule({ delayMs: 15000, callback: failed });
        link.addEventListener('load', loaded, { once: true });
        link.addEventListener('error', failed, { once: true });
        required.signal.addEventListener('abort', failed, { once: true });
        required.document.head.append(link);
    });
}
