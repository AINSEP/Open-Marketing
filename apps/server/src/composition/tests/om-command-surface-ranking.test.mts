import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { META_TOOLS } from '@jini-ai/mcp';
import type { CallContext } from '@open-marketing/contracts';
import { expect, it } from 'vitest';
import { bootServer } from '../index.js';
import { bindOmCommandSurface, type SurfaceCommand } from '../om-command-surface.js';
import { createNodeBootIo } from '../serve.js';

const queries = [
    ['show my saved leads', 'om_leads_list'],
    ['how are my campaigns doing', 'om_measure_results'],
    ['launch a campaign', 'om_campaign_propose_launch'],
    ['export a report as CSV', 'om_reports_export_csv'],
    ['make a chart from this spreadsheet', 'assistant_render_ui'],
    ['post to instagram', 'om_browser_commit'],
] as const;

it('ranks the intended built-in commands in the top three of the boot catalog', async () => {
    const root = await mkdtemp(join(tmpdir(), 'om-command-ranking-'));
    const studioRoot = join(root, 'studio');
    const projectRoot = fileURLToPath(new URL('../../../../../', import.meta.url));
    await mkdir(studioRoot);
    await writeFile(join(studioRoot, 'index.html'), '<!doctype html><title>Ranking test</title>');
    const native = createNodeBootIo({ projectRoot, studioRoot, ready() {} });
    let commands: readonly SurfaceCommand[] = [];
    const running = await bootServer({
        io: { ...native, async catalogEvidence(evidence) { commands = evidence.commands; } },
        env: { OM_STATE_ROOT: join(root, 'state') },
        clock: { now: () => 1000 }, ids: { next: () => randomUUID() }, observer: { observe() {} },
    });
    try {
        if (!running.ok) throw new Error(running.error.message);
        expect(commands.some(({ id }) => id.startsWith('vendor_'))).toBe(true);
        const visible = new Set(commands.map(({ id }) => id));
        expect([...visible]).toEqual(expect.arrayContaining(queries.map(([, id]) => id)));
        const callContext: CallContext = {
            scope: { ownerId: 'owner', workspaceId: 'workspace' },
            principal: { kind: 'owner', ownerId: 'owner' },
            runId: 'run', traceId: 'trace', correlationId: 'correlation',
        };
        const context = { callContext, operationId: 'ranking', visible };
        const surface = bindOmCommandSurface({
            commands, admit: ({ toolId, context: caller }) => caller.visible.has(toolId),
            dispatch() { throw new Error('Discovery must not dispatch'); },
        });
        for (const [query, expected] of queries) {
            const reply = await surface.call({ name: META_TOOLS.search, input: { query, limit: 3 } }, { context });
            const [block] = reply.content;
            expect(reply.isError).not.toBe(true);
            if (block?.type !== 'text') throw new Error('Expected text search results');
            const hits = (JSON.parse(block.text) as { id: string }[]).map(({ id }) => id);
            expect.soft(hits, query).toContain(expected);
            console.info(query, hits);
        }
    } finally {
        if (running.ok) await running.value.stop({});
        // Jini seals plugin snapshot directories. Make their contents removable before cleanup.
        const entries = await readdir(root, { recursive: true, withFileTypes: true });
        await Promise.all(entries.filter(entry => entry.isDirectory()).map(entry =>
            chmod(join(entry.parentPath, entry.name), 0o700)));
        await rm(root, { recursive: true, force: true });
    }
}, 120000);
