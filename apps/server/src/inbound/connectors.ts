import { z } from 'zod';
import { connectorGrantListSchema, connectorGrantRequestSchema, connectorGrantRevokedSchema, boundedJsonSchema, type CallContext, type ObserverPort } from '@open-marketing/contracts';
import type { HttpRequest, HttpResponse } from '../ports.js';
import type { ConnectorInstaller } from '@jini-ai/connectors/ports';
import { respond } from './owner.js';
import { localFailure } from '../composition/local-auth.js';
import type { OmTools } from '../om-tool-types.js';
import { connectorOAuthPath, type bindHostedConnectors } from '../composition/hosted-connectors.js';
import { connectorFailure } from '../om-tools/connectors.js';

type Hosted = ReturnType<typeof bindHostedConnectors>;
export const connectorRoutes = {
    'GET /api/connectors/installed': 'om_connectors_list',
    'POST /api/connectors/connect': 'connect_connector',
    'POST /api/connectors/disconnect': 'om_connector_disconnect',
};
const bindingCookie = 'om_mcp_oauth';
const serverIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);

export async function handleConnectorAction({ request, context, tools, operationId }: {
    request: HttpRequest; context: CallContext; tools: OmTools; operationId: string;
}): Promise<HttpResponse> {
    const name = connectorRoutes[request.method + ' ' + request.path as keyof typeof connectorRoutes];
    if (!name) return { status: 404, body: { ok: false, error: { code: 'not_implemented', message: 'Unknown connector route.', retryable: false } } };
    const body = request.readBody && request.method === 'POST' ? await request.readBody({}) : { ok: true as const, value: request.body ?? {} };
    if (!body.ok) return { status: 400, body };
    const parsed = boundedJsonSchema.safeParse(body.value);
    if (!parsed.success) return { status: 400, body: { ok: false, error: { code: 'invalid_input', message: 'Invalid connector request.', retryable: false } } };
    const response = await tools.dispatch({ context, call: { name, input: parsed.data, operationId }, signal: request.signal });
    return { status: response.ok ? 200 : response.error.code === 'invalid_input' ? 400 : 409, body: response, headers: { 'cache-control': 'no-store' } };
}

export async function handleConnectorGrantRequest(input: {
    request: HttpRequest; context: CallContext; grants?: OmTools['connectorGrants']; installer?: Pick<ConnectorInstaller, 'list'>;
}): Promise<HttpResponse> {
    const response = await connectorGrantResponse(input);
    return { ...response, headers: { ...response.headers, 'cache-control': 'no-store' } };
}

async function connectorGrantResponse({ request, context, grants, installer }: Parameters<typeof handleConnectorGrantRequest>[0]): Promise<HttpResponse> {
    if (context.principal.kind !== 'owner') return { status: 403, body: localFailure({ code: 'forbidden', message: 'Connector grants require owner authority' }) };
    if (!grants || !installer) return { status: 503, body: localFailure({ message: 'Connector grants are unavailable' }) };
    try {
        if (request.method === 'GET')
            return respond({ schema: connectorGrantListSchema, outcome: await grants.list({ context, connectors: await installer.list() }) });
        if (request.method === 'POST') return await revokeConnectorGrant({ request, context, grants, installer });
        return { status: 405, headers: { allow: 'GET, POST' }, body: localFailure({ code: 'invalid_input', message: 'Unsupported connector grant request' }) };
    } catch (error) { return { status: 503, body: connectorFailure({ error }) }; }
}

async function revokeConnectorGrant({ request, context, grants, installer }: {
    request: HttpRequest; context: CallContext; grants: NonNullable<OmTools['connectorGrants']>; installer: Pick<ConnectorInstaller, 'list'>;
}): Promise<HttpResponse> {
    const body = request.readBody ? await request.readBody({}) : { ok: true as const, value: request.body };
    if (!body.ok) return { status: 400, body };
    const parsed = connectorGrantRequestSchema.safeParse(body.value);
    if (!parsed.success) return { status: 400, body: localFailure({ code: 'invalid_input', message: 'Invalid connector grant request' }) };
    return respond({ schema: connectorGrantRevokedSchema,
        outcome: await grants.revoke({ context, connectors: await installer.list(), operationId: parsed.data.operationId }) });
}

export async function beginConnectorBrowserSignIn({ request, hosted, randomToken }: {
    request: HttpRequest; hosted: Hosted; randomToken(): string;
}): Promise<HttpResponse> {
    const serverId = serverIdSchema.safeParse(request.path.slice((connectorOAuthPath + '/start/').length));
    if (!serverId.success) return { status: 400, body: 'Invalid connector ID.' };
    const browserBinding = randomToken();
    try {
        const redirectUri = hosted.callback({ serverId: serverId.data });
        const result = await hosted.oauth.beginConnect({ serverId: serverId.data, redirectUri, browserBinding });
        if (result.kind !== 'redirect_required') return { status: 409, body: 'This connector uses device sign-in.' };
        return { status: 303, body: '', headers: { location: result.authorizationUrl, 'cache-control': 'no-store',
            'referrer-policy': 'no-referrer', 'set-cookie': browserCookie({ value: browserBinding, redirectUri }) } };
    } catch (error) { return { status: 409, body: connectorFailure({ error }), headers: { 'cache-control': 'no-store' } }; }
}

const callbackParams = z.object({ state: z.string().min(1).max(16384), code: z.string().min(1).max(4096).optional(), error: z.string().max(256).optional() });

export async function completeConnectorBrowserSignIn({ request, hosted, context, observer }: { request: HttpRequest; hosted: Hosted; context: CallContext; observer: ObserverPort }): Promise<HttpResponse> {
    const serverId = serverIdSchema.safeParse(request.path.slice((connectorOAuthPath + '/callback/').length));
    const params = callbackParams.safeParse(request.query);
    const browserBinding = request.headers?.cookie?.match(/(?:^|;\s*)om_mcp_oauth=([a-f0-9]{64})(?:;|$)/)?.[1];
    if (!serverId.success || !params.success || !browserBinding) return { status: 400, body: 'Invalid connector sign-in callback.', headers: { 'cache-control': 'no-store' } };
    const redirectUri = hosted.callback({ serverId: serverId.data });
    const headers = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' };
    const clearBinding = { 'set-cookie': browserCookie({ value: '', redirectUri }) };
    try {
        await hosted.oauth.completeAuthorizationCallback({ serverId: serverId.data, redirectUri, params: params.data, browserBinding });
        return { status: 303, body: '', headers: { ...headers, ...clearBinding, location: '/#/connect' } };
    } catch (error) {
        const failure = connectorFailure({ error }).error;
        const outcome = failure.message.split(':', 1)[0]!;
        observer.observe({ operation: 'connector.oauth.callback', outcome,
            correlationId: context.correlationId, traceId: context.traceId });
        // An older tab can return after a newer attempt has set the browser's cookie.
        return { status: 400, body: failure.message, contentType: 'text/plain; charset=utf-8',
            headers: outcome === 'OAUTH_INVALID_STATE' ? headers : { ...headers, ...clearBinding } };
    }
}

function browserCookie({ value, redirectUri }: { value: string; redirectUri: string }): string {
    const url = new URL(redirectUri);
    return bindingCookie + '=' + value + '; HttpOnly; SameSite=Lax; Path=' + url.pathname + '; Max-Age=' + (value ? '600' : '0')
        + (url.protocol === 'https:' ? '; Secure' : '');
}
