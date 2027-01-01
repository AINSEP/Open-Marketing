import { openFetchFrontendStream, type FrontendSessionBridgeArgs } from "@jini-ai/chat/browser/frontend-session-bridge";
import type { VoiceInputSource } from "@jini-ai/voice";
import { createWebSpeechVoiceSource } from "@jini-ai/voice/browser";
import type { Outcome, StudioNavigationTarget, ObserverPort } from "@open-marketing/contracts";
import { studioNavigationTargetSchema } from "@open-marketing/contracts";
import type { BrowserRoutePort } from "../../features/navigate/index.js";
import type { StudioRuntime, TimerPort } from "../../shared/api/index.js";
import { timeoutReason } from "../../shared/api/index.js";
import { currentRoute, goToRoute, recordPath } from "../../shared/ui/route-location.js";

/** Access may itself throw in restricted browser contexts; appearance then uses System. */
export function browserStorage(required: { host: Window }): Storage | null {
  try { return required.host.localStorage; }
  catch { /* Restricted browser storage leaves the system appearance in effect. */ return null; }
}

/** Host adapter receives browser objects explicitly. No module import touches them. */
export function browserRuntime(required: { host: Window; now: () => number; nextId: () => string }): StudioRuntime {
  const timers = browserTimers({ host: required.host });
  const clock = { now: required.now };
  const voiceInput = browserVoiceInput(required);
  return { clock, voiceInput, ids: { next: required.nextId }, timers, abort: () => new AbortController(), draftStorage: browserDraftStorage(required) };
}
/** Jini fixes the language when a source is made, so each capture gets one in the document's current language. */
function browserVoiceInput({ host }: { host: Window }): VoiceInputSource {
  const source = () => createWebSpeechVoiceSource({ language: host.document.documentElement.lang });
  return { isAvailable: () => source().isAvailable(), createCapture: () => source().createCapture() };
}
function browserDraftStorage({ host }: { host: Window }): StudioRuntime['draftStorage'] {
  try { return host.localStorage; }
  catch { /* Draft persistence is optional when browser storage is restricted. */ return undefined; }
}
function browserTimers(required: { host: Window }): TimerPort {
  return {
    schedule(input) { return required.host.setTimeout(input.callback, Math.max(0, input.delayMs)); },
    cancel(input) { required.host.clearTimeout(input.handle as number); },
    wait(input) {
      const deferred = Promise.withResolvers<void>();
      if (input.signal?.aborted) { deferred.resolve(); return deferred.promise; }
      const finish = (): void => { required.host.clearTimeout(handle); input.signal?.removeEventListener("abort", finish); deferred.resolve(); };
      const handle = required.host.setTimeout(finish, input.delayMs);
      input.signal?.addEventListener("abort", finish, { once: true });
      return deferred.promise;
    },
  };
}
/** Studio URLs are clean paths: the path carries the page and the query its tab and selection. */
export function browserRoutes(required: { host: Window }): BrowserRoutePort {
  const { host } = required;
  return {
    read() { return currentRoute({ host }).slice(1); },
    write(input): Outcome<StudioNavigationTarget> {
      const parsed = studioNavigationTargetSchema.safeParse(input.target);
      if (!parsed.success) return { ok: false, error: { code: "invalid_input", message: "Unsupported browser route", retryable: false } };
      try {
        const record = input.record === undefined ? '' : '/' + recordPath({ record: input.record });
        goToRoute({ route: parsed.data + record + (input.query ? '?' + input.query : '') }, { host });
        return { ok: true, value: parsed.data };
      }
      catch { return { ok: false, error: { code: "unavailable", message: "Browser route update failed", retryable: false } }; }
    },
    listen({ listener }) {
      host.addEventListener('hashchange', listener);
      host.addEventListener('popstate', listener);
      return () => {
        host.removeEventListener('hashchange', listener);
        host.removeEventListener('popstate', listener);
      };
    },
  };
}

/** Jini's foreign request ABI is confined here. Bound response writes get one 15s deadline,
 * same-origin cookies and tracing; an interrupted write is never automatically retried.
 * @complexity One HTTP call; no retained queues or credentials.
 */
export function browserFrontendRequest(required: { fetch: typeof fetch; runtime: StudioRuntime; observer: ObserverPort }):
  (input: { url: string; init: RequestInit; timeoutMs: number }) => Promise<Response> {
  return async input => {
    const controller = required.runtime.abort();
    const abort = () => controller.abort(input.init.signal?.reason);
    input.init.signal?.addEventListener('abort', abort, { once: true });
    if (input.init.signal?.aborted) abort();
    const handle = required.runtime.timers.schedule({ delayMs: Math.min(input.timeoutMs, 15000), callback: () => controller.abort(timeoutReason()) });
    const correlationId = required.runtime.ids.next({}); const traceId = required.runtime.ids.next({});
    let outcome = 'unavailable';
    try {
      const headers = new Headers(input.init.headers); headers.set('x-correlation-id', correlationId); headers.set('x-trace-id', traceId);
      if (input.init.method !== 'POST' || !/^\/api\/frontend-sessions\/[A-Za-z0-9_-]{1,256}\/responses$/.test(input.url)) throw new Error('Invalid frontend response route');
      const response = await required.fetch(input.url, { ...input.init, method: 'POST', headers, signal: controller.signal, credentials: 'same-origin', redirect: 'error' });
      if (controller.signal.aborted) throw new Error('Frontend response interrupted');
      outcome = String(response.status); return response;
    } finally {
      required.runtime.timers.cancel({ handle }); input.init.signal?.removeEventListener('abort', abort);
      try { required.observer.observe({ operation: 'studio.frontend.response', outcome, correlationId, traceId }); }
      catch { /* Diagnostics cannot change response delivery. */ }
    }
  };
}

export function browserFrontendStream(required: { fetch: typeof fetch; onSignInRequired(): void }): FrontendSessionBridgeArgs['openStream'] {
  return input => openFetchFrontendStream({ url: input.url, headers: () => input.headers ?? {} }, {
    fetch: required.fetch,
    trackFetch: send => async (resource, init) => {
      const response = await send(resource, init);
      if (!init?.signal?.aborted && (response.status === 401 || response.status === 403)) required.onSignInRequired();
      return response;
    },
  });
}
