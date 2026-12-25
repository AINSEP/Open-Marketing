import { buildSandboxProxyDataUrl } from '@jini-ai/ui/mcp-ui/surfaces';

/** The local server serves chat cards with an opaque CSP sandbox under the desktop window's strict
 * policy. Other hosts keep Jini's data: page.
 * @complexity O(1). */
export function sandboxProxyUrl(required: { location: Pick<Location, 'hostname' | 'port' | 'origin'> }): URL {
  const { hostname, port, origin } = required.location;
  if (hostname === '127.0.0.1' && port) return new URL('http://127.0.0.1:' + port + '/sandbox-proxy');
  return new URL(buildSandboxProxyDataUrl({ hostOrigin: origin }));
}
