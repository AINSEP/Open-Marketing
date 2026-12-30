/** Browser effects for the Automations page; main.ts injects the document, the API origin and the module loader. */
import { createPluginPageHost } from '../../../shared/api/plugin-page.js';
import type { PluginPageBrowser, PluginPageHost } from '../../../shared/api/plugin-page.js';
import type { schedulerInvoke } from './scheduler.js';

/** The surface `mountScheduler` from the Scheduler plugin's ui module takes and returns. */
export interface SchedulerModule {
    mountScheduler(required: { root: HTMLElement; invoke: ReturnType<typeof schedulerInvoke>; rules: unknown }): { readonly ready: Promise<unknown>; dispose(): void };
}
export type StudioSchedulerHost = PluginPageHost<SchedulerModule>;

/** @example createBrowserSchedulerHost({ document, runtime, baseUrl: location.origin, importModule: ({ url }) => import(url) }); */
export function createBrowserSchedulerHost(browser: PluginPageBrowser): StudioSchedulerHost {
    return createPluginPageHost(browser, { label: 'Scheduler', section: 'section.jini-scheduler', parse: schedulerModule });
}

function schedulerModule({ value }: { value: unknown }): SchedulerModule {
    const mount = typeof value === 'object' && value !== null ? (value as { mountScheduler?: unknown }).mountScheduler : undefined;
    if (typeof mount !== 'function') throw new Error('The Scheduler plugin module does not export mountScheduler');
    return value as SchedulerModule;
}
