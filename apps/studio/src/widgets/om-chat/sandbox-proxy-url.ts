import { buildSandboxProxyDataUrl } from '@jini-ai/ui/mcp-ui';

/** The local server hosts chat cards at localhost so they work under the desktop window's strict
 * policy. Other hosts keep Jini's data: page.
 * @complexity O(1). */
export function sandboxProxyUrl(required: { location: Pick<Location, 'hostname' | 'port' | 'origin'> }): URL {
  const { hostname, port, origin } = required.location;
  if (hostname === '127.0.0.1' && port) return new URL('http://localhost:' + port + '/sandbox-proxy');
  return new URL(buildSandboxProxyDataUrl({ hostOrigin: origin }));
}
