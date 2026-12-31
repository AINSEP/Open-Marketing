import { useEffect, useRef, useState, type MouseEvent } from 'react';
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
    function closePopup() {
        popup.current?.close();
        popup.current = null;
    }
    useEffect(() => closePopup, [input.provider.id]);
    const refresh = useRef(flow.refresh);
    const [browserError, setBrowserError] = useState(false);
    refresh.current = flow.refresh;
    useEffect(() => {
        if (flow.connected) input.onConnected();
    }, [flow.connected, input.onConnected]);
    useEffect(() => {
        if (!flow.challenge) return;
        const controller = input.runtime.abort();
        const cancel = () => controller.abort();
        flow.signal?.addEventListener('abort', cancel, { once: true });
        const url = flow.challenge.authorizationUrl;
        if (popup.current && !popup.current.closed) popup.current.location.replace(url);
        else void openBrowserSignIn({ ...input, url, signal: controller.signal }).then(ready => {
            if (!ready && !controller.signal.aborted) setBrowserError(true);
        }).catch(() => { if (!controller.signal.aborted) setBrowserError(true); });
        let next: unknown;
        function poll() {
            refresh.current();
            next = input.runtime.timers.schedule({ delayMs: 1500, callback: poll });
        }
        next = input.runtime.timers.schedule({ delayMs: 1500, callback: poll });
        return () => {
            flow.signal?.removeEventListener('abort', cancel);
            cancel();
            closePopup();
            input.runtime.timers.cancel({ handle: next });
        };
    }, [flow.challenge, flow.signal, input.api, input.runtime]);
    useEffect(() => {
        if (flow.error && !flow.challenge) closePopup();
    }, [flow.error, flow.challenge]);
    return { ...flow, browserError, signIn(event: MouseEvent<HTMLButtonElement>) {
        if (!flow.canSignIn || flow.awaitingOperation) return;
        setBrowserError(false);
        popup.current = event.currentTarget.ownerDocument.defaultView?.open('about:blank', '_blank') ?? null;
        if (popup.current) popup.current.opener = null;
        flow.signIn();
    } };
}
