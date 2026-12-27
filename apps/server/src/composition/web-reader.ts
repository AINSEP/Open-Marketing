import { ToolInputError } from '@jini-ai/core';
import { expandIpv6 } from '@jini-ai/core/net';
import { classifyAddress, createHttpClient, createNodeGuardedHttpPorts, EgressRefusedError, guardedFetch } from '@jini-ai/platform/http/guarded';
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
    fetchPage(input: { page: Record<string, unknown>; workspaceId: string; signal?: AbortSignal; ownerRequested?: boolean }): Promise<Outcome<unknown>>;
}
type GuardPorts = ReturnType<typeof createNodeGuardedHttpPorts>;

/** Public web search and anonymous page reading use Jini's guarded client. A signed-in owner chat
 * can read a local origin; private redirects must keep the original origin and pinned peer.
 * No credentials, cookies or browser are used.
 * @example const web = createWebReader({ loadSearch: () => load({ moduleUrl }) });
 * @complexity O(1) construction with no network; one bounded request chain per call.
 */
export function createWebReader(required: { loadSearch(): Promise<Record<string, unknown>> },
    optional: { timed?: (required: { client: HttpClientPort }) => HttpClientPort; ports?: GuardPorts } = {}): WebReader {
    const ports = optional.ports ?? createNodeGuardedHttpPorts({});
    const wrap = ({ client }: { client: HttpClientPort }) => optional.timed?.({ client }) ?? client;
    const client = wrap({ client: pageClient({ ports }) });
    const http = { fetch: ({ url }: { url: string }, init: RequestInit) => guardedFetch({ client, url, timeoutMs: 8000 },
        { headers: init.headers, signal: init.signal ?? undefined, redirect: 'error' }) };
    return {
        search: ({ query, limit, signal }) => readWeb({ work: async () => {
            const search = searchModuleSchema.parse(await required.loadSearch()).default;
            return search.invoke({ input: { query, limit }, capabilities: { http }, signal });
        } }),
        fetchPage: ({ page, workspaceId, signal, ownerRequested }) => readWeb({ work: () => {
            const input = readWebFetchInput(page);
            const origin = ownerRequested ? URL.parse(input.url) : null;
            const httpClient = origin ? wrap({ client: pageClient({ ports, origin }) }) : client;
            return fetchWebPage({ input, ports: { httpClient, htmlToMarkdown, nowMs: ports.clock.nowMs }, rateLimitScope: workspaceId }, { signal });
        } }),
    };
}

function pageClient({ ports, origin }: { ports: GuardPorts; origin?: URL }) {
    const initialHost = origin?.hostname.replace(/^\[|\]$/g, '');
    let firstHop = true;
    let privatePeer: string | undefined;
    return createHttpClient({ ...ports, userAgent: 'Open-Marketing', policy: {
        allowedSchemes: ['http', 'https'], denyPrivateAddresses: true, devHostAllowlist: initialHost ? [initialHost] : [], maxRedirects: 5,
        connectTimeoutMs: 10000, maxResponseBytes: 4 * 1024 * 1024, maxDecompressedBytes: 4 * 1024 * 1024,
    }, transport: { async requestPinned(input) {
        const url = new URL(input.request.url);
        const ip = input.peer.ip;
        const kind = classifyAddress({ ip });
        const local = kind === 'loopback' || kind === 'private';
        if (firstHop && local && url.origin === origin?.origin) privatePeer = ip;
        firstHop = false;
        if (metadataPeer({ ip, host: url.hostname }) || (kind !== 'public' && (privatePeer !== ip || url.origin !== origin?.origin))) {
            const message = 'the requested network destination is forbidden';
            throw new EgressRefusedError({ message }, { callerSafeMessage: message });
        }
        return ports.transport.requestPinned(input);
    } } });
}

const cloudHosts = new Set(['metadata', 'metadata.google.internal', 'instance-data', 'instance-data.ec2.internal']);
const cloudIpv4 = new Set(['100.100.100.200', '168.63.129.16']);
function metadataPeer({ ip, host }: { ip: string; host: string }): boolean {
    if (cloudHosts.has(host.replace(/\.$/, '')) || cloudIpv4.has(ip)) return true;
    const v6 = expandIpv6({ address: ip });
    if (!v6) return false;
    const canonical = new URL('http://[' + ip + ']').hostname;
    if (canonical === '[fd00:ec2::254]') return true;
    // IPv4 provider endpoints can be expressed through mapped IPv6 and transition prefixes.
    const groups = v6[0] === 0x2002 ? v6.slice(1, 3) : v6.slice(-2);
    return cloudIpv4.has(groups.flatMap(group => [group >> 8, group & 255]).join('.'));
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
