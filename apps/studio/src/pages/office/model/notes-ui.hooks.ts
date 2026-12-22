import { useEffect, useState } from 'react';
import type { NotesOperations } from '@jini-ai/office/notes/wire';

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

export function noteErrorText({ error }: { error: unknown }): string {
    return error instanceof Error ? error.message : String(error);
}
