import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import type { CallContext } from '@open-marketing/contracts';
import { bindServerDatabase } from '../src/composition/database.js';
import { bindOfficeNotes, officeNoteTools, readOfficeNote } from '../src/composition/office-notes-tools.js';
import { noteVisibility, openWorkspaceNotes } from '../src/composition/office-notes.js';
import { fitsToolOutput } from '../src/om-tool-schema.js';

const keyA = 'a'.repeat(64);
const keyB = 'b'.repeat(64);
const draft = { title: 'Launch plan', body: 'Ship the autumn offer.', tags: ['Launch'], links: [] };

function fixture() {
    const native = new Database(':memory:');
    native.pragma('foreign_keys = ON');
    native.exec(readFileSync(new URL('../migrations/0017_office_notes.sql', import.meta.url), 'utf8'));
    let sequence = 0;
    const open = ({ workspaceKey }: { workspaceKey: string }) => openWorkspaceNotes({ db: native, workspaceKey,
        ids: { next: () => 'note-' + String(++sequence) }, clock: { now: () => 1000 + sequence } });
    return { native, open };
}

describe('workspace notes', () => {
    it('answers "not found" for every use of another workspace\'s note', () => {
        const { native, open } = fixture();
        try {
            const own = open({ workspaceKey: keyA });
            const other = open({ workspaceKey: keyB });
            const note = own.create(draft);
            const target = { id: note.id, revision: note.revision };
            const unavailable = 'This note is unavailable.';
            expect(() => other.get({ id: note.id })).toThrow(unavailable);
            expect(() => other.links({ id: note.id })).toThrow(unavailable);
            expect(() => other.backlinks({ kind: 'note', id: note.id })).toThrow(unavailable);
            expect(() => other.update({ ...draft, ...target })).toThrow(unavailable);
            expect(() => other.save({ ...draft, ...target })).toThrow(unavailable);
            expect(() => other.append({ ...target, markdown: 'Mine now.' })).toThrow(unavailable);
            expect(() => other.trash(target)).toThrow(unavailable);
            expect(() => other.create({ ...draft, links: [{ kind: 'note', id: note.id }] })).toThrow('A linked note is unavailable.');
            expect(other.find({ query: '' }).notes).toEqual([]);
            expect(other.find({ query: 'autumn' }).notes).toEqual([]);
            own.trash(target);
            expect(() => other.restore({ id: note.id })).toThrow('This note is not in the trash.');
            expect(other.trashed()).toEqual([]);
            expect(own.restore({ id: note.id })).toMatchObject({ body: draft.body, revision: 1 });
        } finally { native.close(); }
    });

    it('moves a note to the trash and back without deleting it', () => {
        const { native, open } = fixture();
        try {
            const notes = open({ workspaceKey: keyA });
            const note = notes.save(draft);
            expect(() => notes.trash({ id: note.id, revision: 2 })).toThrow('This note changed.');
            expect(notes.trash({ id: note.id, revision: 1 })).toEqual({ id: note.id, title: draft.title });
            expect(() => notes.get({ id: note.id })).toThrow('This note is unavailable.');
            expect(notes.find({ query: 'autumn' }).notes).toEqual([]);
            expect(notes.trashed()).toMatchObject([{ id: note.id, title: draft.title, tags: ['launch'] }]);
            notes.restore({ id: note.id });
            expect(notes.find({ query: 'autumn' }).notes).toMatchObject([{ id: note.id }]);
            expect(notes).not.toHaveProperty('remove');
        } finally { native.close(); }
    });

    it('leaves no note behind when recording its owner fails', () => {
        const { native, open } = fixture();
        try {
            native.exec("CREATE TRIGGER refuse_owner BEFORE INSERT ON om_note_scope BEGIN SELECT RAISE(ABORT, 'refused'); END");
            const notes = open({ workspaceKey: keyA });
            expect(() => notes.create(draft)).toThrow('refused');
            expect(() => notes.save(draft)).toThrow('refused');
            expect(native.prepare('SELECT COUNT(*) AS count FROM notes').get()).toEqual({ count: 0 });
            expect(native.prepare("SELECT COUNT(*) AS count FROM notes_fts WHERE notes_fts MATCH 'autumn'").get()).toEqual({ count: 0 });
        } finally { native.close(); }
    });

    it('refuses a workspace key that could change the SQL it is written into', () => {
        for (const workspaceKey of [`${'a'.repeat(63)}'`, "x' OR '1'='1", '', 'A'.repeat(64)]) {
            expect(() => noteVisibility({ workspaceKey })).toThrow('Invalid workspace key.');
        }
        expect(noteVisibility({ workspaceKey: keyA })('n.id')).toContain(`scope.workspace_id = '${keyA}'`);
    });
});

const owner = ({ workspaceId }: { workspaceId: string }): CallContext => ({
    scope: { ownerId: 'notes-owner', workspaceId },
    principal: { kind: 'owner', ownerId: 'notes-owner' },
    correlationId: 'notes-correlation', traceId: 'notes-trace',
});

function toolFixture() {
    const { native } = fixture();
    const context = owner({ workspaceId: 'workspace-a' });
    const database = bindServerDatabase({ native, context, observer: { observe: vi.fn() } });
    let sequence = 0;
    const run = bindOfficeNotes({ db: native, unit: database.unit, ids: { next: () => 'note-' + String(++sequence) }, clock: { now: () => 1000 } });
    const tools = officeNoteTools({ run });
    const tool = ({ name }: { name: string }) => tools.find(definition => definition.name === name)!;
    const call = ({ name, input, as = context }: { name: string; input: Record<string, unknown>; as?: CallContext }) =>
        tool({ name }).invoke({ context: as, input });
    return { native, context, run, tools, tool, call, other: owner({ workspaceId: 'workspace-b' }) };
}

describe('note tools', () => {
    it('keeps the fields an update leaves out, and asks before trashing only', async () => {
        const { native, context, tools, tool, call } = toolFixture();
        try {
            expect(tools.filter(definition => definition.prepareReview).map(({ name }) => name)).toEqual(['om_note_trash']);
            expect(tools.map(({ name }) => name).filter(name => /delete|remove/u.test(name))).toEqual([]);
            expect(await call({ name: 'om_note_create', input: draft })).toMatchObject({ ok: true, value: { id: 'note-1', revision: 1 } });
            expect(await call({ name: 'om_note_rename', input: { id: 'note-1', revision: 1, title: 'Winter plan' } }))
                .toMatchObject({ ok: true, value: { title: 'Winter plan', revision: 2 } });
            expect(await call({ name: 'om_note_get', input: { id: 'note-1' } }))
                .toMatchObject({ ok: true, value: { body: draft.body, tags: ['launch'] } });
            expect(await call({ name: 'om_note_update', input: { id: 'note-1', revision: 1, body: 'Lost edit' } })).toMatchObject({ ok: false });
            const review = await tool({ name: 'om_note_trash' }).prepareReview!({ context, input: { id: 'note-1', revision: 2 } });
            expect(review).toMatchObject({ ok: true, value: { reviewTitle: 'Move this note to Trash?' } });
            expect(await call({ name: 'om_note_trash', input: { id: 'note-1', revision: 2 } }))
                .toEqual({ ok: true, value: { id: 'note-1', title: 'Winter plan', trashed: true } });
            expect(await call({ name: 'om_note_list', input: { trashed: true } })).toMatchObject({ ok: true, value: { notes: [{ id: 'note-1' }] } });
            expect(await call({ name: 'om_note_restore', input: { id: 'note-1' } })).toMatchObject({ ok: true, value: { id: 'note-1' } });
        } finally { native.close(); }
    });

    it('pages long lists and long texts so that every result fits the tool limit', async () => {
        const { native, call } = toolFixture();
        try {
            const tags = Array.from({ length: 30 }, (_, index) => String(index).padEnd(48, 'x'));
            for (let index = 0; index < 50; index += 1)
                await call({ name: 'om_note_create', input: { title: 'Note ' + String(index), tags } });
            const first = await call({ name: 'om_note_list', input: {} }) as { ok: true; value: { notes: unknown[]; nextOffset: number } };
            expect(fitsToolOutput({ value: first })).toBe(true);
            expect(first.value.notes.length).toBeLessThan(50);
            const rest = await call({ name: 'om_note_list', input: { offset: first.value.nextOffset } });
            expect(rest).toMatchObject({ ok: true });
            expect(first.value.notes.length + (rest as typeof first).value.notes.length).toBe(50);

            const body = '\u0001'.repeat(12_000);
            const links = Array.from({ length: 40 }, (_, index) => ({ kind: 'task', id: String(index).padEnd(200, 'x') }));
            await call({ name: 'om_note_create', input: { title: 'Long', body, links } });
            let text = '';
            let offset: number | undefined = 0;
            while (offset !== undefined) {
                const part = await call({ name: 'om_note_get', input: { id: 'note-51', offset } }) as
                    { ok: true; value: { body: string; nextOffset?: number } };
                expect(fitsToolOutput({ value: part })).toBe(true);
                text += part.value.body;
                offset = part.value.nextOffset;
            }
            expect(text).toBe(body);
        } finally { native.close(); }
    });

    it('will not replace a long text from one part of it', async () => {
        const { native, call } = toolFixture();
        try {
            const body = 'a'.repeat(10_001);
            await call({ name: 'om_note_create', input: { title: 'Long', body } });
            const change = { id: 'note-1', revision: 1, body: body.slice(0, 10_000) };
            expect(await call({ name: 'om_note_update', input: change }))
                .toMatchObject({ ok: false, error: { message: expect.stringContaining('replaceWholeText') } });
            expect(await call({ name: 'om_note_get', input: { id: 'note-1', offset: 10_000 } })).toMatchObject({ ok: true, value: { body: 'a', revision: 1 } });
            expect(await call({ name: 'om_note_update', input: { ...change, replaceWholeText: true } }))
                .toMatchObject({ ok: true, value: { revision: 2 } });
        } finally { native.close(); }
    });

    it('keeps a link to a trashed note through update, rename and append', async () => {
        const { native, call } = toolFixture();
        try {
            await call({ name: 'om_note_create', input: { title: 'Target' } });
            await call({ name: 'om_note_create', input: { title: 'Source', links: [{ kind: 'note', id: 'note-1' }] } });
            await call({ name: 'om_note_trash', input: { id: 'note-1', revision: 1 } });
            await call({ name: 'om_note_update', input: { id: 'note-2', revision: 1, body: 'New text' } });
            await call({ name: 'om_note_rename', input: { id: 'note-2', revision: 2, title: 'Renamed' } });
            expect(await call({ name: 'om_note_append', input: { id: 'note-2', revision: 3, markdown: 'More.' } }))
                .toMatchObject({ ok: true, value: { revision: 4 } });
            await call({ name: 'om_note_restore', input: { id: 'note-1' } });
            expect(await call({ name: 'om_note_links', input: { id: 'note-2' } }))
                .toMatchObject({ ok: true, value: { links: [{ kind: 'note', id: 'note-1' }] } });
        } finally { native.close(); }
    });

    it('refuses another workspace through the tools and the page reads', async () => {
        const { native, run, tool, call, other } = toolFixture();
        try {
            await call({ name: 'om_note_create', input: draft });
            const missing = { ok: false, error: { message: expect.stringContaining('This note is unavailable.') } };
            const target = { id: 'note-1', revision: 1 };
            expect(await call({ name: 'om_note_get', input: { id: 'note-1' }, as: other })).toMatchObject(missing);
            expect(await call({ name: 'om_note_append', input: { ...target, markdown: 'Mine now.' }, as: other })).toMatchObject(missing);
            expect(await call({ name: 'om_note_trash', input: target, as: other })).toMatchObject(missing);
            expect(await tool({ name: 'om_note_trash' }).prepareReview!({ context: other, input: target })).toMatchObject({ ok: false });
            expect(await readOfficeNote({ run, command: { id: 'note.get', value: { id: 'note-1' }, context: other } })).toMatchObject(missing);
            expect(await readOfficeNote({ run, command: { id: 'note.list', value: {}, context: other } }))
                .toEqual({ ok: true, value: { notes: [], truncated: false } });
        } finally { native.close(); }
    });
});
