import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import { idSchema, type Scope } from '@open-marketing/contracts';
import type { NoteStore } from '@jini-ai/memory';
import { serviceDefinition } from './service-definition.js';

export type WorkspaceMemory = { notes: NoteStore; stateRoot: string };

function workspaceRoot({ stateRoot, scope }: { stateRoot: string; scope: Scope }) {
    const workspaceId = createHash('sha256').update(JSON.stringify([scope.ownerId, scope.workspaceId])).digest('hex');
    return join(stateRoot, 'workspace-memory', workspaceId);
}

/** OM owns the workspace namespace and the tool surface. Jini owns the note format and storage. */
export function workspaceMemoryDefinitions({ memory }: { memory?: WorkspaceMemory }) {
    if (!memory) return [];
    const { notes, stateRoot } = memory;
    return [
        { ...serviceDefinition({ name: 'om_memory_save', policy: 'write', sideEffects: 'local-record',
            capability: `Remember a business fact in this Open Marketing workspace.
Use when: The user asks you to remember a business fact for later.
Don't use when: The information is a password, token, or other credential.
Arguments: Provide a short reusable topic name and the exact fact to remember.
Returns: The saved topic ID and name.
Side effects: Saves the fact in local OM memory.
Fails when: The topic or fact is invalid.`,
            schema: z.strictObject({ name: z.string().trim().min(1).max(120).describe('Short stable topic name.'),
                fact: z.string().trim().min(1).max(4000).describe('The business fact the user requested to remember.') }),
            async invoke({ context: { scope }, value }) {
                const dataDir = workspaceRoot({ stateRoot, scope });
                const note = await notes.upsertEntry({ dataDir, input: { name: value.name, description: 'Workspace business fact', type: 'fact', body: value.fact } });
                return { ok: true, value: { id: note.id, name: note.name } };
            } }),
            search: { keywords: ['remember business fact', 'Open Marketing assistant memory', 'save workspace fact'],
                queries: ['Remember this date for later.', 'Save this in Open Marketing memory.'] } },
        { ...serviceDefinition({ name: 'om_memory_list', policy: 'read',
            capability: `List saved business fact topics in this Open Marketing workspace.
Use when: You need to find the ID of a remembered fact.
Arguments: Pass the cursor from the previous page to continue.
Returns: Up to 100 saved topics in this workspace and a cursor when more topics remain.
Fails when: The workspace note store cannot be read.`,
            schema: z.strictObject({ cursor: z.string().max(16).regex(/^[1-9][0-9]*$/)
                .refine(value => Number.isSafeInteger(Number(value))).optional().describe('Continuation from the previous page.') }),
            async invoke({ context: { scope }, value }) {
                const entries = await notes.listActiveEntries({ dataDir: workspaceRoot({ stateRoot, scope }) });
                const start = Number(value.cursor ?? 0);
                const items = entries.slice(start, start + 100);
                const next = start + items.length;
                return { ok: true, value: { items, cursor: next < entries.length ? String(next) : null } };
            } }),
            search: { keywords: ['list remembered facts', 'browse workspace memory', 'saved business notes'],
                queries: ['Show me everything you remember about my business.'] } },
        { ...serviceDefinition({ name: 'om_memory_get', policy: 'read',
            capability: `Read a saved business fact by its note ID.
Use when: You have the note ID of a fact to recall. Find IDs with om_memory_list.
Returns: The saved note, or found: false if the note is missing.
Fails when: The note ID is invalid or the workspace note store cannot be read.`,
            schema: z.strictObject({ id: idSchema.describe('Saved OM memory note ID.') }), async invoke({ context: { scope }, value }) {
                const note = await notes.readEntry({ dataDir: workspaceRoot({ stateRoot, scope }), id: value.id });
                return { ok: true, value: note ?? { found: false } };
            } }),
            search: { keywords: ['read remembered fact', 'look up saved memory', 'specific workspace memory'],
                queries: ['What did I ask you to remember about our refund policy?'] } },
    ];
}
