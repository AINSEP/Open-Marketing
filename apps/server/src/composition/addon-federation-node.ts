/** Node wire effects under the existing federation protocol adapters; imports are inert. */
import { readFetchResponseText, ResponseLimitExceededError } from '@jini-ai/platform/fetch-with-timeout';
import type { StdioServerParameters } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { JSONRPCMessageSchema } from '@modelcontextprotocol/sdk/types.js';
import type { AddonFederationEffects } from './addon-federation.js';

/** Bind fetch and the installed SDK process transport once at the executable root.
 * SDK owns stdio framing/buffer bounds; federation owns MCP validation, timeouts and fences.
 * @example createNodeFederationEffects({ fetch, stdio: input => new StdioClientTransport(input) });
 * @returns Lazy HTTP/stdio effects; factory never opens a socket/process.
 * @complexity HTTP <=32 MiB per response; stdio <=32 MiB per frame, no retained transcript.
 */
export function createNodeFederationEffects(required: { fetch: typeof fetch; stdio: (input: StdioServerParameters) => Transport }): AddonFederationEffects {
  return {
    // JINI gap: createFetchMcpHttpExchange does not pass the request signal to its body reader, so it cannot cancel a stalled response stream independently of fetch.
    exchange: { async send(input, options) {
      const response = await required.fetch(input.url, { method: input.method, headers: input.headers,
        body: options?.body, signal: options?.signal, redirect: 'error' });
      try {
        const { text } = await readFetchResponseText({
          response, signal: options?.signal, maxResponseBytes, strictUtf8: true, result: 'details',
        });
        return { status: response.status, contentType: response.headers.get('content-type') ?? '',
          sessionId: response.headers.get('mcp-session-id') ?? undefined,
          wwwAuthenticate: response.headers.get('www-authenticate') ?? undefined, text };
      } catch (error) {
        if (error instanceof ResponseLimitExceededError) throw new RangeError('MCP response byte cap');
        throw error;
      }
    } },
    openStdio: input => openStdio({ ...input, stdio: required.stdio }),
  };
}

/** Not a catalog limit: a memory guard against a server that streams without end (the 1.5 MB Higgsfield
 * catalog is far below it). One value for HTTP bodies and stdio lines. */
const maxResponseBytes = 32 * 1024 * 1024;

// Detached Jini launchers need the host's public MCP runtime URL to resolve their SDK.
const pluginMcpModule = import.meta.resolve('@jini-ai/mcp');

/** Adapt the installed SDK's async transport to Jini's narrow channel ABI. No shell or stderr log.
 * Abort closes the child; opaque SDK errors become fixed close reasons, never credential output.
 */
async function openStdio(required: Parameters<AddonFederationEffects['openStdio']>[0] & {
  stdio: (input: StdioServerParameters) => Transport;
}): ReturnType<AddonFederationEffects['openStdio']> {
  required.signal?.throwIfAborted();
  const transport = required.stdio({ command: required.server.command, args: [...required.server.args ?? []],
    env: { ...required.server.env, JINI_PLUGIN_MCP_MODULE: pluginMcpModule }, cwd: required.server.cwd, stderr: 'ignore', maxBufferSize: maxResponseBytes });
  let receive: (input: { message: string }) => void = () => undefined;
  let closed: (input: { reason: string }) => void = () => undefined;
  const close = (): void => { void transport.close().catch(() => closed({ reason: 'MCP channel close failed' })); };
  transport.onmessage = message => receive({ message: JSON.stringify(message) });
  transport.onclose = () => { required.signal?.removeEventListener('abort', close); closed({ reason: 'MCP channel closed' }); };
  transport.onerror = () => { closed({ reason: 'MCP channel failed' }); close(); };
  required.signal?.addEventListener('abort', close, { once: true });
  try { await transport.start(); required.signal?.throwIfAborted(); }
  catch { required.signal?.removeEventListener('abort', close); close(); throw new Error('MCP process unavailable'); }
  return {
    send({ message }) { void transport.send(JSONRPCMessageSchema.parse(JSON.parse(message))).catch(() => { closed({ reason: 'MCP send failed' }); close(); }); },
    onMessage({ listener }) { receive = listener; }, onClose({ listener }) { closed = listener; }, close,
  };
}
