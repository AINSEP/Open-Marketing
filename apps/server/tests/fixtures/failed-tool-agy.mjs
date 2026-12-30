/** Fake CLI subprocess with real MCP transport, scoped to the test agent's loopback listener. */
import assert from 'node:assert/strict';

assert(process.argv.includes('-p') && process.argv.includes('gemini-4-neon-high'), 'Fake CLI requires the exact print-mode launch');
await turn();

async function turn() {
    const [{ Client }, { StreamableHTTPClientTransport }, { META_TOOLS }] = await Promise.all([
        import('@modelcontextprotocol/sdk/client/index.js'),
        import('@modelcontextprotocol/sdk/client/streamableHttp.js'),
        import('@jini-ai/mcp'),
    ]);
    const url = new URL(process.env.OM_CLI_MCP_URL ?? '');
    assert.equal(url.origin, 'http://127.0.0.1:' + url.port);
    assert.equal(url.pathname, '/mcp');
    const client = new Client({ name: 'failed-tool-fixture', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(url, {
        requestInit: { headers: { authorization: 'Bearer ' + process.env.OM_CLI_MCP_TOKEN } },
    }));
    try {
        const result = await client.callTool({ name: META_TOOLS.executeReadonly,
            arguments: { toolId: 'om_reports_get', input: { reportId: 'report_missing' } } });
        assert.equal(result.isError, true);
        assert.match(JSON.stringify(result.content), /report.*not found/i);
        console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'The report was not found.' } }));
    } finally { await client.close(); }
}
