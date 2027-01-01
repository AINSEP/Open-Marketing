import { pagePluginOff } from '../../../shared/api/installed-addons.hooks.js';
import calendarPlugin from '@jini-ai/agent-plugins/calendar' with { type: 'json' };
import { useEffect, useRef, useState } from 'react';
import type { Outcome } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import type { MountedCalendar, StudioCalendarHost } from './browser.js';
import { watchChatWrites } from '../../../shared/api/plugin-page.js';
import type { PluginPageChat } from '../../../shared/api/plugin-page.js';
import { calendarFailure, calendarInvoke, calendarUnavailable, calendarWrites, type CalendarView } from './calendar.js';

export type CalendarChat = PluginPageChat;

export interface CalendarPageProps {
    readonly api: StudioApiPort;
    readonly runtime: StudioRuntime;
    readonly session: CalendarChat;
    readonly host?: StudioCalendarHost;
    /** Changes when add-ons change, so switching the plugin on reopens the page without a reload. */
    readonly revision?: number;
    readonly locale?: string;
}
type OpenInput = Pick<CalendarPageProps, 'api' | 'runtime' | 'locale' | 'host'> & { container: HTMLElement; signal: AbortSignal; release: (() => void)[] };

/** Mount the plugin fragment once per page visit and refresh it when a chat tool call writes to the calendar. */
export function useCalendarPage(props: CalendarPageProps) {
    const container = useRef<HTMLDivElement>(null);
    const [view, setView] = useState<CalendarView>({ kind: 'loading' });
    const [attempt, setAttempt] = useState(0);
    const [failures, setFailures] = useState(0);
    const { api, runtime, session, host, revision, locale } = props;
    useEffect(() => {
        const element = container.current;
        if (!element) return;
        const controller = runtime.abort();
        const release: (() => void)[] = [];
        let mounted: MountedCalendar | undefined;
        let stopWatching = (): void => undefined;
        setView({ kind: 'loading' });
        void openCalendar({ api, runtime, locale, host, container: element, signal: controller.signal, release })
            .catch((error: unknown): Outcome<never> => ({ ok: false, error: { code: 'protocol_mismatch', retryable: false,
                message: error instanceof Error ? error.message : 'The Calendar page could not open' } }))
            .then(async result => {
                if (controller.signal.aborted) { if (result.ok) result.value.destroy(); return; }
                if (!result.ok) {
                    const off = await pagePluginOff({ api, signal: controller.signal, id: calendarPlugin.name, error: result.error });
                    if (controller.signal.aborted) return;
                    setView(calendarFailure({ error: result.error, off }));
                    setFailures(count => count + 1);
                    return;
                }
                setFailures(0);
                mounted = result.value;
                stopWatching = watchChatWrites({ session, changes: calendarWrites, refresh: () => void mounted?.refresh() });
                setView({ kind: 'ready' });
            });
        return () => { controller.abort(); stopWatching(); mounted?.destroy(); for (const remove of release) remove(); element.replaceChildren(); };
    }, [api, runtime, session, host, revision, locale, attempt]);
    useEffect(() => {
        if (view.kind !== 'failed' || !view.error.retryable) return;
        // Keep the warning and manual action visible while waiting on transient failures.
        const delayMs = 1000 * 2 ** Math.min(Math.max(0, failures - 1), 5);
        const handle = runtime.timers.schedule({ delayMs, callback: () => setAttempt(count => count + 1) });
        return () => runtime.timers.cancel({ handle });
    }, [failures, runtime, view]);
    return { container, view, retry: () => { setFailures(0); setAttempt(count => count + 1); } };
}

async function openCalendar(input: OpenInput): Promise<Outcome<MountedCalendar>> {
    const { host } = input;
    if (!host || !input.api.calendarPage) return calendarUnavailable({ message: 'This Studio has no Calendar page connection' });
    const page = await input.api.calendarPage({ signal: input.signal });
    if (!page.ok) return page;
    const entry = page.value.assets.find(path => path.endsWith('/calendar.js'));
    if (!entry) return { ok: false, error: { code: 'protocol_mismatch', message: 'The Calendar page declares no calendar.js entry', retryable: false } };
    for (const path of page.value.assets.filter(asset => asset.endsWith('.css'))) {
        input.release.push(await host.loadStylesheet({ path, signal: input.signal }));
    }
    const root = host.render({ container: input.container, html: page.value.html });
    if (!root) return { ok: false, error: { code: 'protocol_mismatch', message: 'The Calendar fragment has no calendar section', retryable: false } };
    const module = await host.importModule({ path: entry });
    const mounted = module.mountCalendar({ root, invoke: calendarInvoke({ api: input.api, runtime: input.runtime, signal: input.signal }) },
        { ...(input.locale ? { locale: input.locale } : {}), ...(page.value.timeZone ? { timeZone: page.value.timeZone } : {}) });
    let ready = false;
    try {
        ready = await mounted.ready !== false;
        if (ready) return { ok: true, value: mounted };
    } finally {
        if (!ready) mounted.destroy();
    }
    return { ok: false, error: { code: 'expired', message: 'The Calendar events could not load', retryable: true } };
}
