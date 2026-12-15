import { useEffect, useRef, useState } from 'react';
import type { Outcome } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import type { MountedCalendar, StudioCalendarHost } from './browser.js';
import { calendarFailure, calendarInvoke, calendarUnavailable, settledCalendarWrites, type CalendarView } from './calendar.js';

/** The slice of the chat session the page watches; the Studio ChatSession satisfies it. */
export interface CalendarChat {
    getSnapshot(): { readonly tools: readonly { operationId: string; name: string; status: string }[] };
    subscribe(required: { listener: () => void }): () => void;
}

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
            .catch((error: unknown) => calendarUnavailable({ message: error instanceof Error ? error.message : 'The Calendar page could not open' }))
            .then(result => {
                if (controller.signal.aborted) { if (result.ok) result.value.destroy(); return; }
                if (!result.ok) { setView(calendarFailure({ error: result.error })); return; }
                mounted = result.value;
                stopWatching = watchChatWrites({ session, refresh: () => void mounted?.refresh() });
                setView({ kind: 'ready' });
            });
        return () => { controller.abort(); stopWatching(); mounted?.destroy(); for (const remove of release) remove(); element.replaceChildren(); };
    }, [api, runtime, session, host, revision, locale]);
    return { container, view };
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
    await mounted.ready;
    return { ok: true, value: mounted };
}

/** Refresh after each newly completed calendar write in the chat dock, never for writes made before mount. */
function watchChatWrites({ session, refresh }: { session: CalendarChat; refresh: () => void }): () => void {
    let seen = settledCalendarWrites({ tools: session.getSnapshot().tools, seen: new Set() }).seen;
    return session.subscribe({ listener: () => {
        const next = settledCalendarWrites({ tools: session.getSnapshot().tools, seen });
        seen = next.seen;
        if (next.changed) refresh();
    } });
}
