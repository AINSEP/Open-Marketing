import { useEffect, useRef, useState } from 'react';
import { checkedScheduleValue, cronPreview, onceInstantFromWall, onceWallFromState } from '@jini-ai/ui/core';
import type { AppError, Outcome } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { watchChatWrites, type PluginPageChat } from '../../../shared/api/plugin-page.js';
import type { StudioSchedulerHost } from './browser.js';
import { schedulerInvoke, schedulerWrites } from './scheduler.js';

export interface AutomationsPageProps {
    readonly api: StudioApiPort;
    readonly runtime: StudioRuntime;
    readonly session: PluginPageChat;
    readonly host?: StudioSchedulerHost;
    /** Changes when add-ons change, so switching the plugin on reopens the page without a reload. */
    readonly revision?: number;
}
export type AutomationsView = { kind: 'loading' } | { kind: 'ready' } | { kind: 'failed'; error: AppError };
type OpenInput = Pick<AutomationsPageProps, 'api' | 'runtime' | 'host'> & { container: HTMLElement; signal: AbortSignal; release: (() => void)[] };

const rules = { checkedScheduleValue, cronPreview, onceInstantFromWall, onceWallFromState };

/** Mount the plugin fragment, and mount it again after a chat tool call changes a schedule. */
export function useAutomationsPage(props: AutomationsPageProps) {
    const container = useRef<HTMLDivElement>(null);
    const [view, setView] = useState<AutomationsView>({ kind: 'loading' });
    const [writes, setWrites] = useState(0);
    const [attempt, setAttempt] = useState(0);
    const { api, runtime, session, host, revision } = props;
    useEffect(() => watchChatWrites({ session, changes: schedulerWrites, refresh: () => {
        // The plugin page has no refresh call, and mounting again would throw away an open form.
        if (!container.current?.querySelector('[data-editor]:not([hidden])')) setWrites(count => count + 1);
    } }), [session]);
    useEffect(() => {
        const element = container.current;
        if (!element) return;
        const controller = runtime.abort();
        const release: (() => void)[] = [];
        setView({ kind: 'loading' });
        void openScheduler({ api, runtime, host, container: element, signal: controller.signal, release })
            .catch((error: unknown) => unavailable({ message: error instanceof Error ? error.message : 'The Automations page could not open' }))
            .then(result => {
                if (!controller.signal.aborted) setView(result.ok ? { kind: 'ready' } : { kind: 'failed', error: result.error });
            });
        return () => { controller.abort(); for (const remove of release) remove(); element.replaceChildren(); };
    }, [api, runtime, host, revision, writes, attempt]);
    return { container, view, retry: () => setAttempt(count => count + 1) };
}

async function openScheduler(input: OpenInput): Promise<Outcome<void>> {
    const { host } = input;
    if (!host || !input.api.schedulerPage) return unavailable({ message: 'This Studio has no Automations page connection' });
    const page = await input.api.schedulerPage({ signal: input.signal });
    if (!page.ok) return page;
    const entry = page.value.assets.find(path => path.endsWith('/scheduler.js'));
    for (const path of page.value.assets.filter(asset => asset.endsWith('.css'))) {
        input.release.push(await host.loadStylesheet({ path, signal: input.signal }));
    }
    const root = host.render({ container: input.container, html: page.value.html });
    if (!entry || !root) return { ok: false, error: { code: 'protocol_mismatch', message: 'The Scheduler page is incomplete', retryable: false } };
    const module = await host.importModule({ path: entry });
    if (input.signal.aborted) return unavailable({ message: 'Automations page closed' });
    const mounted = module.mountScheduler({ root, rules, invoke: schedulerInvoke({ api: input.api, runtime: input.runtime, signal: input.signal }) });
    input.release.push(() => mounted.dispose());
    await mounted.ready;
    return { ok: true, value: undefined };
}

function unavailable({ message }: { message: string }): Outcome<never> {
    return { ok: false, error: { code: 'unavailable', message, retryable: false } };
}
