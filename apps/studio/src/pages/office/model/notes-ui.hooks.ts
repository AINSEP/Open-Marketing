import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react';
import type { NotesUi } from '@jini-ai/office/notes/react';
import type { NotesOperations } from '@jini-ai/office/notes/wire';
import { announceDraft } from './notes-draft.js';

type ReadState<T> = { value?: T; error?: string };
type ReadInput<T> = { bridge: NotesOperations; read(): Promise<T>; live?: boolean | undefined };

/** Read once, and again after every chat change while `live`. Only the newest answer is shown. */
function watchRead<T>({ bridge, read, live = true, publish }: ReadInput<T> & { publish(state: ReadState<T>): void }) {
    let latest = 0;
    const load = () => {
        const turn = ++latest;
        read().then(value => { if (turn === latest) publish({ value }); })
            .catch((error: unknown) => { if (turn === latest) publish({ error: noteErrorText({ error }) }); });
    };
    load();
    const unwatch = live ? bridge.onChanged({ listener: load }) : undefined;
    return () => { latest += 1; unwatch?.(); };
}

export function useNotesRead<T>({ bridge, read, live }: ReadInput<T>): ReadState<T> | undefined {
    const [state, setState] = useState<ReadState<T>>();
    useEffect(() => watchRead({ bridge, read, live, publish: setState }), [bridge, read, live]);
    return state;
}

/** Run a confirmed action as soon as it appears, once. */
export function useConfirmOnce({ onConfirm }: { onConfirm(): Promise<void> }): void {
    const asked = useRef(false);
    useEffect(() => {
        if (asked.current) return;
        asked.current = true;
        void onConfirm();
    }, [onConfirm]);
}

/** Report each editor change from the editor's own element. */
export function useDraftChange({ onChange }: { onChange: NotesUi['RichTextEditor'] extends ComponentType<infer P> ? P extends { onChange: infer C } ? C : never : never }) {
    const ref = useRef<HTMLDivElement>(null);
    const changed = useCallback((change: { markdown: string }) => {
        if (ref.current) announceDraft({ target: ref.current, event: 'edit' });
        onChange(change);
    }, [onChange]);
    return { ref, onChange: changed };
}

export function noteErrorText({ error }: { error: unknown }): string {
    return error instanceof Error ? error.message : String(error);
}
