import assert from 'node:assert/strict';

const origin = 'https://mcp.higgsfield.ai';
const token = 'fixture-higgsfield-access';
const resource = { resource: origin + '/mcp', authorization_servers: [origin] };
const metadata = { issuer: origin, authorization_endpoint: origin + '/oauth2/authorize',
  token_endpoint: origin + '/oauth2/token', registration_endpoint: origin + '/oauth2/register',
  response_types_supported: ['code'], code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none'], grant_types_supported: ['authorization_code'],
  scopes_supported: ['openid', 'email', 'offline_access'] };
const oauthPaths = new Map([
  ['GET /.well-known/oauth-protected-resource/mcp', { body: resource }],
  ['GET /.well-known/oauth-protected-resource', { body: resource }],
  ['GET /.well-known/oauth-authorization-server', { body: metadata }],
  ['GET /.well-known/openid-configuration', { body: metadata }],
  ['POST /oauth2/register', { body: { client_id: 'fixture-client', token_endpoint_auth_method: 'none' }, status: 201 }],
  ['POST /oauth2/token', { body: { access_token: token, refresh_token: 'fixture-refresh', token_type: 'Bearer', expires_in: 3600 } }],
]);
const readTool = { name: 'models_explore', inputSchema: { type: 'object' } };
const imageTool = { name: 'generate_image', inputSchema: { type: 'object', required: ['params'],
  properties: { params: { type: 'object', properties: { prompt: { type: 'string' }, count: { type: 'integer' } } } } } };

const videoTool = { ...imageTool, name: 'generate_video' };

export function installHiggsfieldFixture({ io, fault }) {
  installHiggsfieldOAuthFixture({ io, fault });
  io.addonFederation.exchange.send = hostedMcp({ fault, respond });
}

/** Fake Higgsfield OAuth discovery, registration and token exchange; no network. */
export function installHiggsfieldOAuthFixture({ io, fault }) {
  io.oauth.fetchFn = async ({ url: address }, { method } = {}) => {
    const url = new URL(address);
    const path = method + ' ' + url.pathname;
    const fixture = oauthPaths.get(path);
    if (url.origin !== origin || url.search || !fixture) throw fault({ message: 'Unexpected hosted OAuth fixture request: ' + path });
    return Response.json(fixture.body, { status: fixture.status ?? 200 });
  };
}

/** One JSON-RPC hosted MCP endpoint; `respond` answers each request frame after the bearer check. */
export function hostedMcp({ fault, respond: answer }) {
  return async ({ url, method, headers }, { body } = {}) => {
    if (String(url) !== origin + '/mcp' || method !== 'POST')
      throw fault({ message: 'Unexpected hosted MCP fixture request' });
    const frame = JSON.parse(String(body));
    if (frame.id === undefined) return { status: 202, contentType: '', text: '' };
    assert.equal(new Headers(headers).get('authorization'), 'Bearer ' + token, 'Hosted fixture did not receive the bound token');
    return { status: 200, contentType: 'application/json', text: JSON.stringify({ jsonrpc: '2.0', id: frame.id,
      result: await answer({ frame, headers }) }) };
  };
}

function respond({ frame }) {
  switch (frame.method) {
    case 'initialize': return { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fixture-higgsfield', version: '1' } };
    case 'tools/list': return { tools: [readTool, imageTool, videoTool] };
    case 'tools/call':
      assert.equal(frame.params.name, readTool.name, 'Image generation reached the hosted fixture without a verified quote');
      return { content: [{ type: 'text', text: 'Synthetic still-image model' }] };
    default: throw new Error('Unexpected hosted MCP fixture method');
  }
}
