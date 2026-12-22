import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { noteVisibility, openWorkspaceNotes } from '../src/composition/office-notes.js';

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
