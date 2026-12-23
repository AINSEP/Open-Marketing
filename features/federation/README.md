# federation

OM's wrapper around Jini's published MCP transports: one fresh session per invocation, bounded
and schema-checked results, and a dispatch fence checked immediately before egress. Unknown
outcomes remain unknown and are never retried here. Approval, admission and catalog rules live
in the server composition (`apps/server/src/composition/addon-federation.ts`).

Public entry: `@open-marketing/federation` only. Factories are inert.

## Published transport adapters

`createJiniHttpMcpTransport` uses `@jini-ai/mcp/federation`'s `connectMcpHttpSession`.
Supply a fixed `connectionId`, `credentialReference`, `clientInfo`, `timeoutMs` (1..30000),
server-only `spec`, current broker `bearerToken` supplier and `exchange`.

`createJiniStdioMcpTransport` uses `@jini-ai/mcp/federation/stdio`'s
`connectMcpStdioSession`. Supply the same binding and a server-owned `openChannel` callback.
That callback receives only the broker reference and cancellation signal; it owns process
creation, trusted launch configuration, sandboxing, bounded stdout/stderr and process cleanup.
Neither adapter constructs fetch, reads environment/configuration or spawns processes.

Each invocation owns a fresh session and closes it afterward. This adds handshake overhead
but keeps simultaneous operations' authority, arguments and trace metadata independent.
The wrapper adds `io.github.ainsep.openmarketing` MCP `_meta` containing operation/digest/
correlation/trace/run identity at actual send, because Jini's public call API omits metadata.
It checks the dispatch fence after HTTP token lookup and immediately before stdio write.
Dispose cancels active calls, fences pending opens and permits a later distinct invocation.
There are at most 100 active/stalled opens. A late channel/session is closed; cancellation
after handoff maps to unknown. No tool call is automatically replayed.

The HTTP exchange must enforce endpoint/DNS/redirect policy and bound response streaming
**before** producing `text`. Jini's `createFetchMcpHttpExchange` reads `response.text()` without
a streaming cap, so the production composition must inject a guarded exchange. It is used
only with controlled loopback responses in our real fixture. The OM wrapper bounds full RPC
text to 300000 bytes, validates initialize/call response IDs and schemas, and caps MCP/OM
result JSON at 262144 bytes and 100 content items. Only text and structured JSON are projected;
image/audio/resources/links are rejected.

## Verification

One transport suite (`McpTransportPortSuite`, exported from `@open-marketing/federation/testing`)
runs against published Jini protocol doubles and real local HTTP/stdio fixture servers.
