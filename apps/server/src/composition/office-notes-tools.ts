import type Database from 'better-sqlite3';
import type { Note } from '@jini-ai/office/notes';
import { OfficeError } from '@jini-ai/office/storage';
import { idSchema, type CallContext, type ClockPort, type IdPort, type Outcome, type UnitOfWork } from '@open-marketing/contracts';
import { z } from 'zod';
import { fitsToolOutput } from '../om-tool-schema.js';
import { serviceDefinition, workspaceItemReview } from '../om-tools/service-definition.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { scopeKey } from './calendar.js';
import { officeToolAttempt } from './office-doc-tools.js';
import { openWorkspaceNotes, type WorkspaceNotes } from './office-notes.js';

type Run = <T>(input: { context: CallContext; work(notes: WorkspaceNotes): T }) => Promise<Outcome<T>>;
type Ports = { db: Pick<Database.Database, 'prepare' | 'transaction'>; unit: UnitOfWork; ids: IdPort; clock: ClockPort };

const pageSize = 50;
const bodyPage = 10_000;
const id = idSchema.describe('Note ID from om_note_list.');
const revision = z.number().int().positive().describe('Current note revision from om_note_get.');
const title = z.string().trim().min(1).max(160).describe('Note title.');
const body = z.string().max(120_000).describe('Note text in Markdown.');
const tags = z.array(z.string().trim().min(1).max(48)).max(30).describe('Short labels. Saved in lower case.');
const kind = z.enum(['note', 'task', 'pdf', 'document']).describe('What the linked item is.');
const links = z.array(z.strictObject({ kind, id: idSchema.describe('ID of the linked item.') })).max(40)
    .describe('Items this note links to. A linked note must be one of this workspace.');
const target = z.strictObject({ id });
const offset = z.number().int().nonnegative().default(0).describe('Pass the previous nextOffset to continue.');
const revised = target.extend({ revision });
const changes = revised.extend({ title: title.optional(), body: body.optional(), tags: tags.optional(), links: links.optional() });
const replaceWholeText = z.boolean().optional()
    .describe('Required with body when the saved text is longer than one om_note_get part. Set it only after reading every part.');
const updates = changes.extend({ body: body.optional()
    .describe('New text in Markdown. It replaces the whole text; read every part first, or use om_note_append.'), replaceWholeText });

/**
 * Run note work for the caller's workspace in one unit of work. A refusal comes back as a failed Outcome, which
 * also rolls the unit back and keeps Jini's reason.
 */
export function bindOfficeNotes({ db, unit, ids, clock }: Ports): Run {
    return async ({ context, work }) => {
        const settled = await officeToolAttempt({ work: () => unit.transaction({ work: () => officeToolAttempt({
            work: async () => work(openWorkspaceNotes({ db, workspaceKey: scopeKey({ context }), ids, clock })),
        }) }) });
        return settled.ok ? settled.value : settled;
    };
}

/** What a change returns: enough to make the next one, without repeating the text. */
function saved({ note }: { note: Note }) {
    return { id: note.id, title: note.title, tags: note.tags, revision: note.revision, updatedAt: note.updatedAt };
}

/** Change the named fields and keep the rest as they are. */
function change({ notes, value }: { notes: WorkspaceNotes; value: z.infer<typeof changes> }) {
    const current = notes.get({ id: value.id });
    return saved({ note: notes.update({ id: value.id, revision: value.revision, title: value.title ?? current.title,
        body: value.body ?? current.body, tags: value.tags ?? current.tags, links: value.links ?? current.links }) });
}

type List = { key: 'notes' | 'links'; items: readonly unknown[]; offset: number };

function slicePage({ key, items, offset, end }: List & { end: number }) {
    return { [key]: items.slice(offset, end), ...(end < items.length ? { nextOffset: end } : {}) };
}

/** At most a page of items from `offset`, fewer when they would not fit one tool result. */
function listPage({ key, items, offset }: List) {
    let end = Math.min(items.length, offset + pageSize);
    let page = slicePage({ key, items, offset, end });
    while (end > offset + 1 && !fitsToolOutput({ value: { ok: true, value: page } })) {
        end -= 1;
        page = slicePage({ key, items, offset, end });
    }
    return page;
}

function cutNote({ note, offset, size }: { note: Note; offset: number; size: number }) {
    const next = offset + size;
    return { ...note, body: note.body.slice(offset, next), ...(next < note.body.length ? { nextOffset: next } : {}) };
}

/** One part of a note's text. nextOffset marks a cut; the part shrinks until the whole result fits. */
function readPage({ note, offset }: { note: Note; offset: number }) {
    let size = bodyPage;
    let page = cutNote({ note, offset, size });
    while (size > 1 && !fitsToolOutput({ value: { ok: true, value: page } })) {
        size = Math.floor(size / 2);
        page = cutNote({ note, offset, size });
    }
    return page;
}

/** om_note_get gives a long text in parts, so new text written from one part would drop the rest. */
function update({ notes, value }: { notes: WorkspaceNotes; value: z.infer<typeof updates> }) {
    const { replaceWholeText: confirmed, ...fields } = value;
    const unread = fields.body !== undefined && !confirmed && readPage({ note: notes.get({ id: fields.id }), offset: 0 }).nextOffset !== undefined;
    if (unread) {
        throw new OfficeError('invalid-data', 'This note is longer than one part. Read every part and set replaceWholeText, or use om_note_append.');
    }
    return change({ notes, value: fields });
}

function readTools({ run }: { run: Run }): OmToolDefinition[] {
    return [
        serviceDefinition({ name: 'om_note_list', policy: 'read', capability: `List or search the notes of this workspace.
Use when: The user asks what notes exist, or wants to find one by its words.
Returns: Up to 50 note titles with IDs, tags and revisions, and nextOffset when there are more.
Fails when: The note store cannot be read`,
            schema: z.strictObject({ query: z.string().max(200).default('').describe('Words to search for. Empty lists the newest notes.'),
                trashed: z.boolean().default(false).describe('List the notes in the trash instead. The query is then ignored.'),
                offset }),
            invoke: ({ context, value }) => run({ context, work: notes => listPage({ key: 'notes', offset: value.offset,
                items: value.trashed ? notes.trashed() : notes.find({ query: value.query }).notes }) }) }),
        serviceDefinition({ name: 'om_note_get', policy: 'read', capability: `Read one note with its text, tags, links and revision.
Use when: You need a note's text, or its revision before changing it.
Returns: The note. A long text comes in parts, with nextOffset for the next part.
Fails when: The note is not found in this workspace, or is in the trash`,
            schema: target.extend({ offset: z.number().int().nonnegative().default(0).describe('Where in the text to start.') }),
            invoke: ({ context, value }) => run({ context, work: notes => readPage({ note: notes.get({ id: value.id }), offset: value.offset }) }) }),
        serviceDefinition({ name: 'om_note_links', policy: 'read', capability: `List what one note links to.
Use when: The user asks which notes, files or tasks a note refers to.
Returns: The kind and ID of each linked item, with nextOffset when there are more.
Fails when: No such note is available to link from`,
            schema: target.extend({ offset }), invoke: ({ context, value }) => run({ context,
                work: notes => listPage({ key: 'links', items: notes.links({ id: value.id }), offset: value.offset }) }) }),
        serviceDefinition({ name: 'om_note_backlinks', policy: 'read', capability: `List the notes that link to an item.
Use when: The user asks which notes mention a note, file or task.
Returns: Up to 50 linking notes' titles, IDs and revisions, with nextOffset when there are more.
Fails when: A note given as the item is not found in this workspace`,
            schema: z.strictObject({ kind, id: idSchema.describe('ID of the item the notes link to.'), offset }),
            invoke: ({ context, value }) => run({ context, work: notes => listPage({ key: 'notes', offset: value.offset,
                items: notes.backlinks({ kind: value.kind, id: value.id }) }) }) }),
    ];
}

function writeTools({ run }: { run: Run }): OmToolDefinition[] {
    return [
        serviceDefinition({ name: 'om_note_create', policy: 'write', capability: `Save a new note.
Use when: The user asks to write something down or keep it for later.
Returns: The new note's ID, title, tags and revision.
Fails when: The title is empty, or a linked note is unavailable`,
            schema: z.strictObject({ title, body: body.default(''), tags: tags.default([]), links: links.default([]) }),
            invoke: ({ context, value }) => run({ context, work: notes => saved({ note: notes.create(value) }) }) }),
        serviceDefinition({ name: 'om_note_update', policy: 'write', capability: `Change a note's title, text, tags or links.
Use when: The user asks to rewrite or edit a saved note. Fields left out stay as they are.
A new body replaces the whole text; read every part first, or use om_note_append.
Returns: The note's new revision.
Fails when: The note is not found, it changed after the given revision, or a long text would be replaced without replaceWholeText`,
            schema: updates, invoke: ({ context, value }) => run({ context, work: notes => update({ notes, value }) }) }),
        serviceDefinition({ name: 'om_note_append', policy: 'write', capability: `Add text to the end of a note.
Use when: The user asks to add to a note without rewriting it.
Returns: The note's revision after the addition.
Fails when: The note is missing, or the revision is out of date`,
            schema: revised.extend({ markdown: z.string().trim().min(1).max(16_000).describe('Markdown to add after the current text.') }),
            invoke: ({ context, value }) => run({ context, work: notes => saved({ note: notes.append(value) }) }) }),
        serviceDefinition({ name: 'om_note_rename', policy: 'write', capability: `Rename a note.
Use when: Only the title of a note should change.
Returns: The note's new title and revision.
Fails when: The note to rename is not found, or it was edited in the meantime`,
            schema: revised.extend({ title }), invoke: ({ context, value }) => run({ context, work: notes => change({ notes, value }) }) }),
        serviceDefinition({ name: 'om_note_restore', policy: 'write', capability: `Take a note out of the trash.
Use when: The user wants a trashed note back. Find it with om_note_list and trashed set to true.
Returns: The restored note's ID, title and revision.
Fails when: The note is not in this workspace's trash`,
            schema: target, invoke: ({ context, value }) => run({ context, work: notes => saved({ note: notes.restore(value) }) }) }),
    ];
}

function trashTool({ run }: { run: Run }): OmToolDefinition {
    return serviceDefinition({ name: 'om_note_trash', policy: 'destructive', capability: `Move a note to the trash after the owner approves.
Use when: The user asks to delete or throw away a note. Notes are never deleted permanently.
Returns: The trashed note's ID and title.
Fails when: The note is not found, or it changed after it was last read`,
        schema: revised,
        prepareReview: async ({ context, value }) => {
            const note = await run({ context, work: notes => notes.get({ id: value.id }) });
            return note.ok ? workspaceItemReview({ title: 'Move this note to Trash?', name: note.value.title, kind: 'Note' }) : note;
        },
        invoke: ({ context, value }) => run({ context, work: notes => ({ ...notes.trash(value), trashed: true }) }) });
}

/** The assistant's note tools. There is no permanent delete. */
export function officeNoteTools({ run }: { run: Run }): OmToolDefinition[] {
    return [...readTools({ run }), ...writeTools({ run }), trashTool({ run })];
}

/** Answer the Notes page's reads with whole records. Its changes go through the tools above. */
export function readOfficeNote({ run, command }: { run: Run; command: { id: string; value: unknown; context: CallContext } }): Promise<Outcome<unknown>> {
    const { context, value } = command;
    return run({ context, work: notes => {
        if (command.id === 'note.list') {
            const { query, trash } = z.strictObject({ query: z.string().max(200).default(''), trash: z.boolean().default(false) }).parse(value);
            return { notes: trash ? notes.trashed() : notes.find({ query }).notes, truncated: false };
        }
        if (command.id === 'note.backlinks') return notes.backlinks(z.strictObject({ kind, id: idSchema }).parse(value));
        if (command.id === 'note.links') return notes.links(target.parse(value));
        return notes.get(target.parse(value));
    } });
}
