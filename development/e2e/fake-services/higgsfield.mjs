import assert from 'node:assert/strict';

const origin = 'https://mcp.higgsfield.ai';
const token = 'fixture-higgsfield-access';
const readTool = { name: 'models_explore', inputSchema: { type: 'object' } };
const imageTool = { name: 'generate_image', inputSchema: { type: 'object', required: ['params'],
  properties: { params: { type: 'object', properties: { prompt: { type: 'string' }, count: { type: 'integer' } } } } } };

export function installHiggsfieldFixture({ io, fault }) {
  /** @type {typeof fetch} */
  const fetchOAuth = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== origin || init?.method !== 'POST') throw fault({ message: 'Unexpected hosted OAuth fixture request' });
    if (url.pathname === '/oauth2/register') return Response.json({ client_id: 'fixture-client', token_endpoint_auth_method: 'none' }, { status: 201 });
    if (url.pathname === '/oauth2/token') return Response.json({ access_token: token, refresh_token: 'fixture-refresh', token_type: 'Bearer', expires_in: 3600 });
    throw fault({ message: 'Unexpected hosted OAuth fixture path' });
  };
  io.oauth.fetchFn = fetchOAuth;
  io.addonFederation.exchange.send = async ({ url, method, headers }, { body } = {}) => {
    if (String(url) !== origin + '/mcp' || method !== 'POST')
      throw fault({ message: 'Unexpected hosted MCP fixture request' });
    const frame = JSON.parse(String(body));
    if (frame.id === undefined) return { status: 202, contentType: '', text: '' };
    return { status: 200, contentType: 'application/json', text: JSON.stringify({ jsonrpc: '2.0', id: frame.id,
      result: respond({ frame, headers }) }) };
  };
}

function respond({ frame, headers }) {
  assert.equal(new Headers(headers).get('authorization'), 'Bearer ' + token, 'Hosted fixture did not receive the bound token');
  switch (frame.method) {
    case 'initialize': return { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fixture-higgsfield', version: '1' } };
    case 'tools/list': return { tools: [readTool, imageTool] };
    case 'tools/call':
      assert.equal(frame.params.name, readTool.name, 'Image generation reached the hosted fixture without a verified quote');
      return { content: [{ type: 'text', text: 'Synthetic still-image model' }] };
    default: throw new Error('Unexpected hosted MCP fixture method');
  }
}
