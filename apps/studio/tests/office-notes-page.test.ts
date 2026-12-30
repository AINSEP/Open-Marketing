import { expect, it, vi } from 'vitest';
import { notesI18n } from '@jini-ai/office/notes';
import { supportedLocales } from '@open-marketing/contracts';
import { officePieceRoute } from '../src/pages/office/model/office-piece.js';
import { NotesPageHeading } from '../src/pages/office/ui/notes-ui.js';
import { noteWrites, notesBridge } from '../src/pages/office/model/office-notes.js';

const id = '11111111-1111-4111-8111-111111111111';

it('gives the Notes page the record id it reads from a note address', () => {
    expect(officePieceRoute({ piece: 'notes', hash: '#/notes/' + id })).toEqual({ piece: 'notes', view: 'editor', params: { ref: id, id } });
    expect(officePieceRoute({ piece: 'notes', hash: '#/notes' })).toEqual({ piece: 'notes', view: 'list' });
});

it('refreshes the Notes page after chat changes a note, not after it reads one', () => {
    const changes = ['om_note_create', 'om_note_append', 'mcp__om__om_note_trash', 'om_note_restore'];
    const reads = ['om_note_list', 'om_note_get', 'mcp__om__om_note_links', 'om_note_backlinks'];
    expect(changes.filter(name => !noteWrites.test(name))).toEqual([]);
    expect(reads.filter(name => noteWrites.test(name))).toEqual([]);
});

it('removes a note by moving it to the trash through the note tool', async () => {
    const run = vi.fn(async (_input: { name: string; input: unknown }) => ({ ok: true as const, value: {} }));
    const connection = {
        api: { toolOperations: { run } }, runtime: { abort: () => new AbortController(), ids: { next: () => id } },
        signal: new AbortController().signal, session: {},
    } as unknown as Parameters<typeof notesBridge>[0];

    await expect(notesBridge(connection).mutate({ operation: 'remove', id, revision: 3 })).resolves.toBeNull();

    expect(run.mock.calls.map(([call]) => [call.name, call.input])).toEqual([['om_note_trash', { id, revision: 3 }]]);
});

it('says the editor holds the whole text when it updates a note', async () => {
    const draft = { id, title: 'Plan', body: 'Text', tags: [], links: [], revision: 4 };
    const run = vi.fn(async (_input: { name: string; input: unknown }) => ({ ok: false as const, error: { code: 'conflict', message: 'Stop here.' } }));
    const connection = {
        api: { toolOperations: { run } }, runtime: { abort: () => new AbortController(), ids: { next: () => id } },
        signal: new AbortController().signal, session: {},
    } as unknown as Parameters<typeof notesBridge>[0];

    await expect(notesBridge(connection).mutate({ operation: 'update', ...draft })).rejects.toThrow('Stop here.');

    expect(run.mock.calls.map(([call]) => call.input)).toEqual([expect.objectContaining({ replaceWholeText: true })]);
});

it('has the same Notes text from Jini for every language Studio offers', () => {
    const copies = supportedLocales.filter(locale => locale !== 'en').map(locale => Object.keys(notesI18n[locale] ?? {}).join('\n'));
    expect(copies[0]).toContain('New note');
    expect(copies.filter(keys => keys !== copies[0])).toEqual([]);
});

it('draws the heading buttons, which are the only way to start a note or go back to the list', () => {
    const header = NotesPageHeading({ title: 'Notes', actions: 'New note' });
    expect(header.props.children).toContain('New note');
});
