import { observabilityBrowserSpansPath } from '@open-marketing/contracts';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';

type FetchInput = Parameters<typeof fetch>[0];
type Call = ReturnType<ObservabilityPort['trackOutboundCall']>;
type Traced = { observability: ObservabilityPort; base: string };
type Sent = { input: FetchInput; init: RequestInit | undefined };

/** The app's own API calls, except the one that sends the spans. */
function apiUrl(required: { base: string; input: FetchInput }): URL | undefined {
  const { base, input } = required;
  const url = new URL(input instanceof Request ? input.url : String(input), base);
  if (url.origin !== new URL(base).origin || url.pathname === observabilityBrowserSpansPath) return undefined;
  return url.pathname.startsWith('/api/') ? url : undefined;
}

/** `init` plus the `traceparent` header. Anything unusual is returned as it was, so the browser's own
 * fetch treats it (or rejects it) exactly as without tracing. No body is read or cloned. */
function withTraceparent(required: { observability: ObservabilityPort; call: Call } & Sent): RequestInit | undefined {
  const { observability, call, input, init } = required;
  try {
    // Spreading a class instance used as `init` would lose its getters.
    if (init && Object.getPrototypeOf(init) !== Object.prototype) return init;
    const traceparent = call.run(() => observability.activeTraceparent?.());
    if (!traceparent) return init;
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.set('traceparent', traceparent);
    return { ...init, headers };
  } catch { /* Optional tracing cannot block the original request. */ return init; }
}

/** Nothing when the call is not ours, or when tracing fails: the request then goes out untouched. */
function startTrace(required: Traced & Sent): { call: Call; init: RequestInit | undefined } | undefined {
  try {
    const { observability, input, init } = required;
    const url = apiUrl(required);
    if (!url) return undefined;
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    const call = observability.trackOutboundCall({ method, url: url.href });
    return { call, init: withTraceparent({ observability, call, input, init }) };
  } catch { /* Fetch must remain usable without an outbound trace. */ return undefined; }
}

function endTrace(required: { call: Call; result: { statusCode?: number; error?: unknown } }): void {
  try { required.call.end(required.result); } catch { /* Tracing never changes the call's result. */ }
}

/** Times each of the app's own API calls and adds its W3C `traceparent` header, so the server's spans
 * join the browser's trace. Calls to other servers or paths pass through untouched: `base` is the API
 * server's address, and relative addresses resolve against it. */
export function tracedFetch(required: { send: typeof fetch } & Traced): typeof fetch {
  const traced: typeof fetch = (input, init) => {
    const trace = startTrace({ observability: required.observability, base: required.base, input, init });
    if (!trace) return required.send(input, init);
    return required.send(input, trace.init).then(
      answer => { endTrace({ call: trace.call, result: { statusCode: answer.status } }); return answer; },
      error => { endTrace({ call: trace.call, result: { error } }); throw error; });
  };
  return traced;
}
