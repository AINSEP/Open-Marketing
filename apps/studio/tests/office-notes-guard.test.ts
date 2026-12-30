// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { announceDraft, cleanDraft, isNoteEdit, markDiscarded, mutateDraft, nextDraft, unsavedDraft, type DraftEvent } from '../src/pages/office/model/notes-draft.js';
import { watchDraft } from '../src/pages/office/model/notes-extras.hooks.js';

function after({ events }: { events: DraftEvent[] }) {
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
        expect(after({ events: ['edit'] })).toBe(true);
        expect(after({ events: ['edit', 'saving'] })).toBe(true);
        expect(after({ events: ['edit', 'saving', 'saved'] })).toBe(false);
        expect(after({ events: ['edit', 'saving', 'edit', 'saved'] })).toBe(true);
        expect(after({ events: ['edit', 'discard'] })).toBe(false);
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

    it('drops the save Jini makes while closing a draft the person discarded, and only that one', async () => {
        const { root: page } = editor();
        const container = document.createElement('div');
        const wrapper = document.createElement('div');
        wrapper.append(page);
        container.append(wrapper);
        const mutate = vi.fn(async () => null);
        const bridge = { mutate } as unknown as Parameters<typeof mutateDraft>[0]['bridge'];
        const mutation = { operation: 'create', title: 'Left', body: '', tags: [], links: [] } as const;
        const save = () => mutateDraft({ root: page, bridge, mutation: { ...mutation, tags: [], links: [] } });

        markDiscarded({ container });
        page.remove();
        await save();
        expect(mutate).not.toHaveBeenCalled();
        await save();
        expect(mutate).toHaveBeenCalledOnce();
    });

    it('saves again once the person types after discarding', async () => {
        const { root, find } = editor();
        const container = document.createElement('div');
        container.append(root);
        const release = watchDraft({ element: container, apply: vi.fn() });
        const mutate = vi.fn(async () => null);
        const bridge = { mutate } as unknown as Parameters<typeof mutateDraft>[0]['bridge'];

        markDiscarded({ container });
        find({ id: 'title' }).dispatchEvent(new Event('input', { bubbles: true }));
        await mutateDraft({ root, bridge, mutation: { operation: 'create', title: 'New', body: '', tags: [], links: [] } });
        release();
        expect(mutate).toHaveBeenCalledOnce();
    });
});
