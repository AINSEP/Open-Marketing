// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { announceDraft, cleanDraft, isNoteEdit, nextDraft, unsavedDraft, type DraftEvent } from '../src/pages/office/model/notes-draft.js';
import { watchDraft } from '../src/pages/office/model/notes-extras.hooks.js';

function after(events: DraftEvent[]) {
    return unsavedDraft({ draft: events.reduce((draft, event) => nextDraft({ draft, event }), cleanDraft) });
}

function editor() {
    const root = document.createElement('div');
    root.innerHTML = `<form class="jini-office-note-editor"><input id="title"><fieldset class="jini-office-note-links">
        <input type="search" id="find"><ul><li><button type="button" id="unlink">x</button></li></ul></fieldset>
        <button type="submit" id="save">Save</button></form><input id="list-search" type="search">`;
    return { root, find: ({ id }: { id: string }) => root.querySelector('#' + id)! };
}

describe('the unsaved note guard', () => {
    it('is unsaved after an edit until a save that carries it works', () => {
        expect(after(['edit'])).toBe(true);
        expect(after(['edit', 'saving'])).toBe(true);
        expect(after(['edit', 'saving', 'saved'])).toBe(false);
        expect(after(['edit', 'saving', 'edit', 'saved'])).toBe(true);
        expect(after(['edit', 'discard'])).toBe(false);
    });

    it('counts typing in the note and removing a link, not searching or pressing Save', () => {
        const { find } = editor();
        expect(isNoteEdit({ type: 'input', target: find({ id: 'title' }) })).toBe(true);
        expect(isNoteEdit({ type: 'click', target: find({ id: 'unlink' }) })).toBe(true);
        expect(isNoteEdit({ type: 'input', target: find({ id: 'find' }) })).toBe(false);
        expect(isNoteEdit({ type: 'input', target: find({ id: 'list-search' }) })).toBe(false);
        expect(isNoteEdit({ type: 'click', target: find({ id: 'save' }) })).toBe(false);
    });

    it('hears the page on its container until it is released', () => {
        const { root, find } = editor();
        const apply = vi.fn();
        const release = watchDraft({ element: root, apply });
        find({ id: 'title' }).dispatchEvent(new Event('input', { bubbles: true }));
        announceDraft({ target: find({ id: 'title' }), event: 'saved' });
        release();
        announceDraft({ target: find({ id: 'title' }), event: 'edit' });
        expect(apply.mock.calls.map(([input]) => input.event)).toEqual(['edit', 'saved']);
    });
});
