import type { AssistantRunRequest, CallContext, Outcome } from "@open-marketing/contracts";
import type { z } from "zod";
import type { routes } from "./cli/http.js";
/** These authority flags come from server ingress or scheduling, never the request body. */
export type OwnerRunOptions = Omit<AssistantRunRequest, 'prompt'> & { automation?: boolean; authenticatedOwner?: boolean };
/** Owner operations derive all scope/grants on the server; no prompt or credential is returned. */
export interface OwnerRunPort {
    start(required: { context: CallContext; prompt: string }, optional?: OwnerRunOptions): Promise<Outcome<z.infer<typeof routes.ask.schema>>>;
    events(required: { context: CallContext; runId: string; after: number }): Promise<Outcome<z.infer<typeof routes.runEvents.schema>>>;
    cancel(required: { context: CallContext; runId: string }): Promise<Outcome<z.infer<typeof routes.cancelRun.schema>>>;
}
/** Host-owned resources. Construction/import is inert; start/stop are explicit. */
export interface LifecyclePort { start(required: Record<string, never>): Promise<Outcome<void>>; stop(required: Record<string, never>): Promise<Outcome<void>> }
/** Transport metadata is available before the bounded, lazy body reader. Existing in-memory
 * callers may still supply body directly. Query values are unique; duplicates fail at ingress. */
export interface HttpRequest {
 readonly onTrace?: (required: { traceId: string }) => void;
 readonly path: string;
 /** DELETE is admitted by transport only for the public withdrawal route (DELETE /c). */
 readonly method: "GET" | "POST" | "DELETE";
 readonly authorization?: string;
 readonly headers?: Readonly<Record<string, string | undefined>>;
 readonly query?: Readonly<Record<string, string>>;
 /** URL search as received, including the leading question mark when present. */
 readonly rawQuery?: string;
 readonly body?: unknown;
 /** Aborted on client disconnect or listener shutdown. */
 readonly signal?: AbortSignal;
 /** Socket peer address (no proxy header is trusted). */
 readonly remoteAddress?: string;
 readonly readBody?: (required: Record<string, never>) => Promise<Outcome<unknown>>;
 /** Original bounded bytes, cached with readBody for signed public callbacks. */
 readonly readRawBody?: (required: Record<string, never>) => Promise<Outcome<Uint8Array>>;
}
/** JSON by default; contentType selects HTML/text/bytes. Headers never contain tainted values. */
export interface HttpResponse {
 readonly rule?: 'sandbox_navigation';
 readonly status: number;
 readonly body: unknown;
 readonly contentType?: string;
 readonly headers?: Readonly<Record<string, string>>;
 /** Internal reason for the server's shutdown reply. */
 readonly unavailableReason?: 'stopping';
 /** Lazy bytes; the listener owns cancellation, including before iteration begins. */
 readonly stream?: { readonly chunks: AsyncIterable<Uint8Array>; cancel(required: Record<string, never>): Promise<void> };
}
/** Local transport admission, independent of framework and owner credential policy. */
export interface LocalRequestGuard {
 reject(required: { request: HttpRequest; origin: string }): 403 | 415 | null;
}
export interface HttpListenerPort { start(required: { handle: (required: HttpRequest) => Promise<HttpResponse> }): Promise<Outcome<void>>; stop(required: Record<string, never>): Promise<Outcome<void>> }
