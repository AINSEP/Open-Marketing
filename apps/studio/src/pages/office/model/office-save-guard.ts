/** Jini registers the editor's save and edit state with the window close handler. */
type SaveGuard = { unsaved(): boolean; version(): unknown; save(): unknown };
export type RegisterOfficeSave = (guard: SaveGuard) => () => void;
const editors = new WeakMap<Element, SaveGuard>();

export function captureOfficeSave({ root, guardClose }: { root: HTMLElement; guardClose?: RegisterOfficeSave }) {
    return { guardClose(guard: SaveGuard) {
        const release = guardClose?.(guard);
        editors.set(root, guard);
        return () => {
            if (editors.get(root) === guard) editors.delete(root);
            release?.();
        };
    } };
}

export function editorSave({ row }: { row: Element }) {
    for (let panel: Element | null = row; panel; panel = panel.parentElement) {
        const guard = editors.get(panel);
        if (guard) return guard;
    }
    return undefined;
}
