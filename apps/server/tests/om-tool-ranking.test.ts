import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ToolMetadata } from '@jini-ai/core';
import { META_TOOLS } from '@jini-ai/mcp';
import type { CallContext } from '@open-marketing/contracts';
import { expect, it } from 'vitest';
import { bootServer } from '../src/composition/index.js';
import { bindOmCommandSurface, type SurfaceCommand } from '../src/composition/om-command-surface.js';
import { createResultPages } from '../src/composition/om-result-pages.js';
import { bundledCalendar, bundledOffice, bundledScheduler, createNodeBootIo } from '../src/composition/serve.js';
import { createDatabaseBackup } from '../src/composition/database-backup.js';
import { createDiagnosticRetention } from '../src/composition/diagnostic-retention.js';

import { readRunAttachmentToolName } from '../src/om-tools/run-attachments.js';

import { withPluginSearch } from '../src/composition/plugin-catalog-search.js';

it('applies manifest vocabulary only to registered commands owned by that plugin', () => {
    const [guide, owned, other] = withPluginSearch({ descriptors: [
        { id: 'guide', pluginId: 'calendar-test', description: 'Read calendar instructions.', pluginDiscovery: {
            keywords: ['appointment book'], capabilities: ['calendar.read'],
            toolKeywords: { get_event: 'find appointment', other: 'wrong package', unknown: 'missing command' },
        } },
        { id: 'vendor_calendar_test_get_event', pluginId: 'calendar-test', description: 'Look up an event.' },
        { id: 'other', pluginId: 'other-package', description: 'Other plugin.' },
    ] });
    expect(guide?.description).toContain('Plugin discovery: appointment book | calendar.read');
    expect(owned?.metadata?.search?.keywords).toBe('find appointment');
    expect(owned?.description).toContain('Plugin discovery: find appointment | calendar.read');
    expect(other?.metadata).toBeUndefined();
});

const queries = [
    ["Can you analyze my CSV?", readRunAttachmentToolName],
    ["What columns are in the spreadsheet I just uploaded?", readRunAttachmentToolName],
    ["Can you read my attachement?", readRunAttachmentToolName],
    ["What's in this PDF I added to the chat?", readRunAttachmentToolName],
    ["Pull the rows from the Excel file I sent.", readRunAttachmentToolName],
    ["Add everyone from my spreadsheet to the lead inbox.", "om_leads_import"],
    ["Import my Excel list of prospects.", "om_leads_import"],
    ["Where are my saved enquiries?", "om_leads_list"],
    ["Show me everyone tagged spring fair.", "om_leads_list"],
    ["Put this new enquiry in the lead inbox.", "om_leads_add"],
    ["Label these prospects as VIP.", "om_leads_tag_add"],
    ["Take the VIP label off these leads.", "om_leads_tag_remove"],
    ["Undo that last change to the lead labels.", "om_leads_tag_undo"],
    ["Who came in through the spring campaign?", "om_leads_verified_list"],
    ["Can I download this report as a spreadsheet?", "om_reports_export_csv"],
    ["Give me a comma separated copy of these results.", "om_reports_export_csv"],
    ["Keep this report so I can open it later.", "om_reports_save"],
    ["Where are the reports I saved?", "om_reports_list"],
    ["Throw away the saved November report.", "om_reports_delete"],
    ["What ads have I set up so far?", "om_campaigns_list"],
    ["Make a copy of my summer campaign.", "om_campaign_duplicate"],
    ["Get this campaign ready to go live next Friday.", "om_campaign_propose_launch"],
    ["Change the headline on my unsent ad.", "om_campaign_update"],
    ["Keep this new ad as a draft.", "om_campaign_save_local"],
    ["Did that campaign launch actually go through?", "om_campaign_reconcile"],
    ["Queue this unpaid post for Friday morning.", "om_posts_schedule"],
    ["What's in the social queue?", "om_posts_list"],
    ["Move that queued post to tomorrow.", "om_posts_reschedule"],
    ["Take that post out of the queue.", "om_posts_cancel"],
    ["Keep this email copy for later without sending it.", "om_email_draft_save"],
    ["Where are my unsent emails?", "om_email_drafts_list"],
    ["Is email set up to send yet?", "om_email_readiness"],
    ["Set a reminder to review this email on Monday.", "om_email_schedule_review"],
    ["Find the PDF I filed in the library.", "om_media_list"],
    ["Get that photo back out of the trash.", "om_media_restore"],
    ["Change the caption and credit on my photo.", "om_media_update_details"],
    ["Empty all the deleted files from the library trash.", "om_media_empty_trash"],
    ["Who's in my saved group of repeat customers?", "om_audience_segment_members"],
    ["Text everyone tagged VIP.", "om_message_send"],
    ["Save a group of recent prospects with the VIP label.", "om_audience_segment_save"],
    ["Find my old chat about summer ads.", "om_conversations_list"],
    ["Start a fresh chat for this campaign.", "om_conversations_create"],
    ["What tables are in the app and how are they connected?", "om_data_describe"],
] as const;

type Surface = ReturnType<typeof bindOmCommandSurface>;

const rankingCall: CallContext = {
    scope: { ownerId: 'owner', workspaceId: 'workspace' },
    principal: { kind: 'owner', ownerId: 'owner' },
    runId: 'run', traceId: 'trace', correlationId: 'correlation',
};

function searchTopThree({ surface, query }: { surface: Surface; query: string }) {
    const context = { callContext: rankingCall, operationId: 'ranking' };
    return surface.call({ name: META_TOOLS.search, input: { query, limit: 3 } }, { context });
}

function hitIds({ reply }: { reply: Awaited<ReturnType<Surface['call']>> }) {
    const [block] = reply.content;
    if (block?.type !== 'text') throw new Error('Expected text search results');
    return (JSON.parse(block.text) as { id: string }[]).map(({ id }) => id);
}

async function expectIntendedInTopThree({ surface }: { surface: Surface }) {
    let passed = 0;
    for (const [query, expected] of queries) {
        const reply = await searchTopThree({ surface, query });
        expect(reply.isError).not.toBe(true);
        const hits = hitIds({ reply });
        expect.soft(hits, query).toContain(expected);
        if (hits.includes(expected)) passed++;
    }
    console.info(`Top three: ${passed}/${queries.length}`);
}

/** Every composed command must provide a non-empty example query. */
function commandsWithoutQueries({ commands }: { commands: readonly SurfaceCommand[] }): string[] {
    return commands
        .filter(({ metadata }) => !(metadata as ToolMetadata | undefined)?.search?.queries?.some(query => query.trim()))
        .map(({ id }) => id)
        .sort();
}

/** Every command's own declared example requests must find it in the first three results. */
async function declaredExampleMisses({ surface, commands }: { surface: Surface; commands: readonly SurfaceCommand[] }) {
    const misses: string[] = [];
    for (const { id, metadata } of commands) {
        for (const query of (metadata as ToolMetadata | undefined)?.search?.queries ?? []) {
            const hits = hitIds({ reply: await searchTopThree({ surface, query }) });
            if (!hits.includes(id)) misses.push(`${id} for ${JSON.stringify(query)}: ${hits.join(', ')}`);
        }
    }
    return misses;
}

async function expectPlaybookTools({ names, projectRoot }: { names: ReadonlySet<string>; projectRoot: string }) {
    const root = join(projectRoot, 'content/agent-plugins/om-playbook/skills/om-playbook/references');
    const files = (await readdir(root, { recursive: true })).filter(file => file.endsWith('.json') && file !== 'index.json').sort();
    for (const file of files) {
        const reference = JSON.parse(await readFile(join(root, file), 'utf8')) as {
            tools: string[]; status?: string; summary?: string; explanation?: string; approval?: string;
        };
        const prose = [reference.summary, reference.explanation, reference.approval].join(' ');
        const mentioned = prose.match(/\b(?:om|addons|integrations|media|assistant)_[a-z0-9_]*[a-z0-9]\b/gu) ?? [];
        const tools = [...new Set([...reference.tools, ...mentioned])];
        expect.soft(tools.filter(tool => !names.has(tool)), file).toEqual([]);
        if (reference.status === 'planned' || reference.status === 'placeholder') expect.soft(tools, file).toEqual([]);
    }
}

/** Jini seals plugin snapshot directories. Make their contents removable before cleanup. */
async function removeSealedRoot({ root }: { root: string }) {
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    await Promise.all(entries.filter(entry => entry.isDirectory()).map(entry =>
        chmod(join(entry.parentPath, entry.name), 0o700)));
    await rm(root, { recursive: true, force: true });
}

type CatalogCheck = (input: { commands: readonly SurfaceCommand[]; names: ReadonlySet<string>; projectRoot: string }) => Promise<void>;
async function withBootCatalog({ check }: { check: CatalogCheck }) {
    const root = await mkdtemp(join(tmpdir(), 'om-command-ranking-'));
    const studioRoot = join(root, 'studio');
    const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
    await mkdir(studioRoot);
    await writeFile(join(studioRoot, 'index.html'), '<!doctype html><title>Ranking test</title>');
    const native = createNodeBootIo({ projectRoot, studioRoot, ready() {} });
    const shipped = {
        calendar: await bundledCalendar({ projectRoot }), office: await bundledOffice({ projectRoot }),
        routines: await bundledScheduler({ projectRoot }),
        databaseBackup: createDatabaseBackup, diagnosticRetention: createDiagnosticRetention,
    };
    let commands: readonly SurfaceCommand[] = [];
    let names: ReadonlySet<string> = new Set();
    const running = await bootServer({
        io: { ...native, ...shipped, async catalogEvidence(evidence) {
            commands = evidence.commands;
            names = new Set(evidence.rows.map(row => row.name));
        } },
        env: { OM_STATE_ROOT: join(root, 'state') },
        clock: { now: () => 1000 }, ids: { next: () => randomUUID() }, observer: { observe() {} },
    });
    try {
        if (!running.ok) throw new Error(running.error.message);
        await check({ commands, names, projectRoot });
    } finally {
        if (running.ok) await running.value.stop({});
        await removeSealedRoot({ root });
    }
}

it('references only composed commands and keeps planned actions out of the playbook', () =>
    withBootCatalog({ check: expectPlaybookTools }), 120000);

it('ranks the intended built-in commands in the top three of the boot catalog', () =>
    withBootCatalog({ async check({ commands }) {
        expect(commands.some(({ id }) => id.startsWith('vendor_'))).toBe(true);
        expect(commands.map(({ id }) => id)).toEqual(expect.arrayContaining(queries.map(([, id]) => id)));
        // The continuation command appears only after a large reply, outside the boot catalog.
        for (const searchable of [commands, [...commands, createResultPages({}).command]]) {
            const surface = bindOmCommandSurface({
                commands: searchable,
                dispatch() { throw new Error('Discovery must not dispatch'); },
            });
            await expectIntendedInTopThree({ surface });
            expect.soft(commandsWithoutQueries({ commands: searchable })).toEqual([]);
            expect.soft(await declaredExampleMisses({ surface, commands: searchable })).toEqual([]);
        }
    } }), 120000);

it('prefers the first-party tool for the same action before applying the search limit', async () => {
    const input = { type: 'object', properties: {} };
    const commands: readonly SurfaceCommand[] = [
        { id: 'mcp_aabb_save_memory', description: 'Open Marketing assistant memory. Save memory.', input, readOnly: false },
        { id: 'om_memory_save', description: 'Save a business fact in workspace memory.', input, readOnly: false },
        { id: 'om_memory_list', description: 'List saved business facts.', input, readOnly: true },
    ];
    const surface = bindOmCommandSurface({ commands, dispatch() { throw new Error('Discovery must not dispatch'); } });
    const callContext: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' },
        principal: { kind: 'owner', ownerId: 'owner' }, traceId: 'trace', correlationId: 'correlation' };
    const reply = await surface.call({ name: META_TOOLS.search, input: { query: 'save memory', limit: 1 } }, {
        context: { callContext, operationId: 'search' },
    });
    const [block] = reply.content;
    if (block?.type !== 'text') throw new Error('Expected text search results');
    expect(JSON.parse(block.text)).toMatchObject([{ id: 'om_memory_save' }]);
});
