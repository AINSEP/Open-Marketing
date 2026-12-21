import assert from 'node:assert/strict';

const issuer = 'https://mail.example.test';
const serverId = 'org-example-gmail-7470d7418c544680';

export function configureHostedConnectorFixture({ io }) {
  io.connectorRegistryFetch = async () => Response.json({ servers: [{ server: {
    name: 'org.example/gmail', version: '1.0.0', description: 'Fixture Gmail MCP',
    remotes: [{ type: 'streamable-http-oauth', url: issuer + '/mcp' }],
  } }] });
  io.oauth.fetchFn = async ({ url }, init) => {
    const endpoint = new URL(String(url));
    assert.equal(endpoint.origin, issuer);
    if (endpoint.pathname.startsWith('/.well-known/oauth-protected-resource'))
      return Response.json({ resource: issuer + '/mcp', authorization_servers: [issuer] });
    if (endpoint.pathname === '/.well-known/oauth-authorization-server') return Response.json({
      issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token',
      registration_endpoint: issuer + '/register', response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['none'], code_challenge_methods_supported: ['S256'],
    });
    if (endpoint.pathname === '/register') return Response.json({ client_id: 'fixture-public-client', token_endpoint_auth_method: 'none' }, { status: 201 });
    if (endpoint.pathname === '/token') {
      assert.match(String(init.body), /code=fixture-code/);
      assert.match(String(init.body), /code_verifier=/);
      return Response.json({ access_token: 'fixture-mail-token', token_type: 'Bearer', expires_in: 3600 });
    }
    throw new Error('Unexpected connector OAuth fixture endpoint');
  };
  io.connectorFederationExchange = { async send(input, options) {
    assert.equal(input.url, issuer + '/mcp');
    assert.equal(input.headers.authorization ?? input.headers.Authorization, 'Bearer fixture-mail-token');
    if (input.method === 'DELETE') return { status: 204, contentType: '', text: '' };
    const request = JSON.parse(options.body);
    if (request.id === undefined) return { status: 202, contentType: '', text: '' };
    const result = remoteResult({ request });
    return { status: 200, contentType: 'application/json', text: JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) };
  } };
}

function remoteResult({ request }) {
  switch (request.method) {
    case 'initialize': return { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fixture-mail', version: '1.0.0' } };
    case 'tools/list': return { tools: [{ name: 'list_emails', description: 'Read recent email subjects.',
      annotations: { readOnlyHint: true }, inputSchema: { type: 'object', required: ['limit'], properties: { limit: { type: 'integer' } } } }] };
    case 'tools/call':
      assert.equal(request.params.name, 'list_emails');
      assert.equal(request.params.arguments.limit, 5);
      return { content: [{ type: 'text', text: 'Fixture subjects 1, 2, 3, 4, 5' }] };
    default: throw new Error('Unexpected connector MCP fixture method');
  }
}

export async function completeHostedConnectorFixture({ ctx }) {
  assert.equal(ctx.scenario.id, '82-gmail');
  const { origin, page } = ctx.session;
  const hop = await page.request.get(origin + '/api/connectors/oauth/start/' + serverId + '?signin=1', { maxRedirects: 0 });
  assert.equal(hop.status(), 303);
  const consent = new URL(hop.headers().location);
  assert.equal(consent.origin, issuer);
  assert.equal(consent.searchParams.get('code_challenge_method'), 'S256');
  const callback = new URL(consent.searchParams.get('redirect_uri'));
  assert.equal(callback.origin, origin);
  callback.searchParams.set('state', consent.searchParams.get('state'));
  callback.searchParams.set('code', 'fixture-code');
  const completed = await page.request.get(callback.href, { maxRedirects: 0 });
  assert.equal(completed.status(), 303);
}
