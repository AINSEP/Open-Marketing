import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { expect, it } from 'vitest';
import { createSqliteFixture } from '@open-marketing/om-db/testing';
import { diagnosticExportCredentialPath, diagnosticExportPath, type CallContext, type DiagnosticExportSettings } from '@open-marketing/contracts';
import { bindServerDatabase } from '../src/composition/database.js';
import { bindServerIntegrations } from '../src/composition/index.js';
import { createNodeBootIo } from '../src/composition/serve.js';
import { handleDiagnosticExport } from '../src/inbound/diagnostic-export.js';
import { bindDiagnosticExport } from '../src/observability/export-settings.js';
import { diagnosticExportDefinitions } from '../src/om-tools/diagnostic-export.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'export', traceId: 'trace' };
const credential = 'synthetic-collector-credential';
const message = 'a private message spoken by a test user';

async function receiver() {
    const received: { path?: string; authorization?: string; body: string }[] = [];
    const server = createServer((request, response) => {
        let body = '';
        request.setEncoding('utf8');
        request.on('data', chunk => { body += chunk; });
        request.on('end', () => {
            received.push({ path: request.url, authorization: request.headers.authorization, body });
            response.writeHead(200).end('{}');
        });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test receiver');
    return { endpoint: 'http://127.0.0.1:' + address.port, received, async close() {
        server.close();
        await once(server, 'close');
    } };
}

function store() {
    const fixture = createSqliteFixture({ migrations: [
        readFileSync(new URL('../../../features/credentials/migrations/0001_credentials.sql', import.meta.url), 'utf8'),
        readFileSync(new URL('../migrations/0006_alerts.sql', import.meta.url), 'utf8'),
    ] });
    const observer = { observe() {} };
    const db = bindServerDatabase({ native: fixture.native, observer, context }).workspace;
    const io = createNodeBootIo({ projectRoot: process.cwd(), studioRoot: process.cwd(), ready() {} });
    const integrations = bindServerIntegrations({ db, observer, io: {
        ...io, loadCredentialMaster: async () => ({ ok: true, value: new Uint8Array(32).fill(9) }),
    }, clock: { now: Date.now }, ids: { next: randomUUID }, stateRoot: process.cwd() });
    return { ...fixture, db, integrations };
}

it('sends selected diagnostic records to a local receiver after using a saved credential reference', async () => {
    const local = store();
    const destination = await receiver();
    const binding = { context, db: local.db, stateRoot: process.cwd(), integrations: () => local.integrations,
        exactSecrets: ['synthetic-owner-token'], stopEnvironmentExport: async () => {}, environmentConfigured: () => false };
    const settings = await bindDiagnosticExport(binding);
    try {
        const target = { endpoint: destination.endpoint, credentialRef: 'collector' };
        const enabled: DiagnosticExportSettings = { enabled: true, target, kinds: ['span', 'error'],
            aiFields: { model: false, toolNames: false, tokens: false } };
        expect(settings.get({ context })).toMatchObject({ ok: true, value: { settings: { enabled: false } } });
        expect(await settings.set({ context, settings: enabled })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        const stored = await handleDiagnosticExport({ context, settings, request: { method: 'POST', path: diagnosticExportCredentialPath,
            body: { endpoint: destination.endpoint, ref: 'collector', value: credential } } });
        expect(stored).toMatchObject({ status: 200, body: { ok: true, value: { stored: true } } });
        const commands = diagnosticExportDefinitions({ settings });
        const write = commands.find(command => command.name === 'om_diagnostic_export_set')!;
        expect(write.exactApproval).toBe(true);
        const allowed = write.ownerAssistantWrite;
        if (typeof allowed !== 'function') throw new Error('Missing export decision');
        expect(await allowed({ context, input: enabled })).toBe(false);
        expect(await allowed({ context, input: { enabled: false } })).toBe(true);
        expect(await write.preflight?.({ context, input: {} })).toMatchObject({ error: { code: 'invalid_input' } });
        expect(await write.preflight?.({ context, input: enabled })).toMatchObject({ ok: true });
        expect(await commands[0].invoke({ context, input: {} })).toMatchObject({ value: { settings: { enabled: false } } });
        expect(await write.invoke({ context, input: enabled })).toMatchObject({ ok: false, error: { code: 'conflict' } });
        expect(await settings.set({ context, settings: enabled })).toMatchObject({ ok: true, value: { settings: enabled } });
        expect(await write.invoke({ context, input: enabled })).toMatchObject({ ok: true, value: { settings: enabled } });
        const read = await handleDiagnosticExport({ context, settings, request: { method: 'GET', path: diagnosticExportPath } });
        expect(read?.body).toMatchObject({ ok: true, value: { settings: enabled } });
        expect(JSON.stringify([read, local.native.prepare('SELECT * FROM om_credential_connection').all()])).not.toContain(credential);
        expect(await settings.set({ context, settings: { ...enabled, target: { ...target, endpoint: destination.endpoint + '/other' } } }))
            .toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        settings.port.trackOperation({ name: 'fixture.operation' }).end({ outcome: 'completed', failed: false });
        settings.port.trackOperation({ name: credential }).end({ outcome: 'completed', failed: false });
        settings.port.reportError({ error: new Error(message + ' ' + credential), context: { operation: 'fixture.error', level: 'error' } });
        await settings.close();
        expect(destination.received.map(record => record.path).sort()).toEqual(['/v1/logs', '/v1/traces']);
        for (const record of destination.received) {
            expect(record.authorization).toBe('Bearer ' + credential);
            expect(record.body).not.toContain(message);
            expect(record.body).not.toContain(credential);
        }
        expect(destination.received.find(record => record.path === '/v1/traces')?.body).toContain('fixture.operation');
        const restored = await bindDiagnosticExport(binding);
        try {
            expect(restored.get({ context })).toMatchObject({ ok: true, value: { settings: enabled } });
            expect(await restored.set({ context, settings: { enabled: false } })).toMatchObject({ ok: true });
            restored.port.trackOperation({ name: 'disabled.operation' }).end({ outcome: 'completed', failed: false });
        } finally { await restored.close(); }
        expect(destination.received).toHaveLength(2);
    } finally {
        await settings.close();
        await destination.close();
        local.close();
    }
});
