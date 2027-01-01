import { useCallback, useEffect, useEffectEvent, useRef, useState, type MouseEvent } from 'react';
import { browserTabSchema } from '@open-marketing/contracts';
import { z } from 'zod';
import { usePluginOAuth } from '../../../shared/api/plugin-oauth.hooks.js';
import type { ShareDialogInput, ShareProvider } from './media-share.hooks.js';

export type ShareConnectionInput = ShareDialogInput & { provider: ShareProvider; onConnected(): void };
const tabs = z.object({ tabs: browserTabSchema.array().max(100) });

/** In Desktop the Studio window disallows popups, so use the existing owner-controlled Browser tab. */
async function openBrowserSignIn(input: Pick<ShareDialogInput, 'api' | 'runtime'> & { url: string; signal: AbortSignal }) {
    const { api, runtime, signal } = input;
    const opened = await api.tool?.({ call: { name: 'om_browser_tabs', operationId: runtime.ids.next({}),
        input: { op: 'open', url: input.url } }, signal });
    if (signal.aborted || !opened?.ok || opened.value.status !== 'completed') return false;
    const parsed = tabs.safeParse(opened.value.output);
    const tab = parsed.success && parsed.data.tabs.find(candidate => candidate.active);
    if (!tab || new URL(tab.url).origin !== new URL(input.url).origin) return false;
    const handed = await api.tool?.({ call: { name: 'om_browser_handoff', operationId: runtime.ids.next({}),
        input: { op: 'request', tabId: tab.tabId, reason: 'sign_in' } }, signal });
    return Boolean(handed?.ok && handed.value.status === 'completed');
}

export function useShareConnection(input: ShareConnectionInput) {
    const flow = usePluginOAuth({ ...input, pluginId: input.provider.id });
    const popup = useRef<Window | null>(null);
    const { api, runtime, onConnected } = input;
    const { connected, challenge, signal, error } = flow;
    const closePopup = useCallback(() => {
        popup.current?.close();
        popup.current = null;
    }, []);
    useEffect(() => closePopup, [closePopup]);
    const refresh = useEffectEvent(flow.refresh);
    const [browserError, setBrowserError] = useState(false);
    useEffect(() => {
        if (connected) onConnected();
    }, [connected, onConnected]);
    useEffect(() => {
        if (!challenge || signal?.aborted) return;
        const local = signal ? undefined : runtime.abort();
        const owner = signal ?? local!.signal;
        let next: unknown;
        const stop = () => {
            signal?.removeEventListener('abort', stop);
            local?.abort();
            runtime.timers.cancel({ handle: next });
            closePopup();
        };
        signal?.addEventListener('abort', stop, { once: true });
        const url = challenge.authorizationUrl;
        if (popup.current && !popup.current.closed) popup.current.location.replace(url);
        else void openBrowserSignIn({ api, runtime, url, signal: owner })
            .catch(() => { /* The window cannot open here, so the screen explains it. */ return false; }).then(ready => {
                if (!ready && !owner.aborted) setBrowserError(true);
            });
        function poll() {
            if (owner.aborted) return;
            next = runtime.timers.schedule({ delayMs: 1500, callback: poll });
            refresh();
        }
        next = runtime.timers.schedule({ delayMs: 1500, callback: poll });
        return stop;
    }, [challenge, signal, api, runtime, closePopup]);
    useEffect(() => {
        if (error && !challenge) closePopup();
    }, [error, challenge, closePopup]);
    return { ...flow, browserError, signIn(event: MouseEvent<HTMLButtonElement>) {
        if (!flow.canSignIn || flow.awaitingOperation) return;
        setBrowserError(false);
        popup.current = event.currentTarget.ownerDocument.defaultView?.open('about:blank', '_blank') ?? null;
        if (popup.current) popup.current.opener = null;
        flow.signIn();
    } };
}
