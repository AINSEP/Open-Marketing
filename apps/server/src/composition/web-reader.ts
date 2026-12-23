import { ToolInputError } from '@jini-ai/core';
import { createHttpClient, createNodeGuardedHttpPorts, guardedFetch } from '@jini-ai/platform/http/guarded';
import { fetchWebPage, htmlToMarkdown, readWebFetchInput } from '@jini-ai/platform/web';
import type { HttpClientPort } from '@jini-ai/core/primitives';
import type { Outcome } from '@open-marketing/contracts';
import { z } from 'zod';
import { localFailure } from './local-auth.js';

const searchModuleSchema = z.object({ default: z.custom<SearchModule>(value => typeof (value as SearchModule | undefined)?.invoke === 'function') });
interface SearchModule {
    invoke(input: { input: { query: string; limit?: number }; signal?: AbortSignal;
        capabilities: { http: { fetch(required: { url: string }, optional: RequestInit): Promise<Response> } } }): Promise<unknown>;
}
export interface WebReader {
    search(input: { query: string; limit?: number; signal?: AbortSignal }): Promise<Outcome<unknown>>;
    fetchPage(input: { page: Record<string, unknown>; workspaceId: string; signal?: AbortSignal }): Promise<Outcome<unknown>>;
}

/** Public web search (Jini's web-search plugin) and page reading (Jini's web_fetch_page logic), both
 * through Jini's guarded client, which refuses private, loopback and link-local destinations on every hop.
 * No credentials, cookies or browser are used.
 * @example const web = createWebReader({ loadSearch: () => load({ moduleUrl }) });
 * @complexity O(1) construction with no network; one bounded request chain per call.
 */
export function createWebReader(required: { loadSearch(): Promise<Record<string, unknown>> },
    optional: { timed?: (required: { client: HttpClientPort }) => HttpClientPort } = {}): WebReader {
    const ports = createNodeGuardedHttpPorts({});
    const guarded = createHttpClient({ ...ports, userAgent: 'Open-Marketing', policy: {
        allowedSchemes: ['http', 'https'], denyPrivateAddresses: true, devHostAllowlist: [], maxRedirects: 5,
        connectTimeoutMs: 10000, maxResponseBytes: 4 * 1024 * 1024, maxDecompressedBytes: 4 * 1024 * 1024,
    } });
    const client = optional.timed?.({ client: guarded }) ?? guarded;
    const http = { fetch: ({ url }: { url: string }, init: RequestInit) => guardedFetch({ client, url, timeoutMs: 8000 },
        { headers: init.headers, signal: init.signal ?? undefined, redirect: 'error' }) };
    return {
        search: ({ query, limit, signal }) => readWeb({ work: async () => {
            const search = searchModuleSchema.parse(await required.loadSearch()).default;
            return search.invoke({ input: { query, limit }, capabilities: { http }, signal });
        } }),
        fetchPage: ({ page, workspaceId, signal }) => readWeb({ work: () => fetchWebPage({ input: readWebFetchInput(page),
            ports: { httpClient: client, htmlToMarkdown, nowMs: () => Date.now() }, rateLimitScope: workspaceId }, { signal }) }),
    };
}

/** Jini's keyless provider reports a human check only as an unreadable page. */
const refusedPage = 'Search provider returned an unrecognized results page.';
const refused = 'The public search engine refused an automated search.';

/** Jini writes these messages for the caller, so the assistant gets the real reason. */
async function readWeb({ work }: { work(): Promise<unknown> }): Promise<Outcome<unknown>> {
    try {
        return { ok: true, value: await work() };
    } catch (error) {
        const code = error instanceof ToolInputError ? 'invalid_input' : 'unavailable';
        const message = error instanceof Error ? error.message : String(error);
        return localFailure({ code, message: message === refusedPage ? refused : message.slice(0, 1024) });
    }
}
