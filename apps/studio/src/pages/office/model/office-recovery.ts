import { editorSave } from './office-save-guard.js';

/** A failure in plain words, with the way to try again when there is one. */
export type OfficeProblem = {
    message: string; actionLabel?: string; run?: () => void | Promise<void>;
    /** Something is still unsaved or missing, so the toast cannot be closed: it holds the only way to try again. */
    keep?: boolean;
    /** For a page whose status row stays filled after a later save works. */
    saved?: () => boolean;
};

/** The PDF viewer prints this in place of the pages when it cannot draw the file. */
export const viewerRows = '.om-office__pdf-sheet > p[role="alert"], .jini-office-pdf-viewer p[role="alert"]';
const notDone = "That didn't work. Please try again.";

export function describeProblem({ root, row, reopen }: { root: HTMLElement; row: Element; reopen: () => void }): OfficeProblem {
    const guard = editorSave({ row });
    if (guard?.unsaved()) return guardedProblem({ root, row, guard });
    if (row.matches('.jini-office-spreadsheets__message')) {
        const refresh = () => {
            if (!editorSave({ row })?.unsaved()) reopen();
        };
        return sheetProblem({ root, reopen: refresh });
    }
    // Jini gives the document buttons no names. Save is the second in its row.
    if (row.matches('.jini-office-docs-status')) {
        if (guard) return { message: notDone };
        const button = root.querySelector<HTMLButtonElement>('.jini-office-docs-actions > button:nth-of-type(2)');
        return { ...saveProblem({ button, what: 'document' }), saved: () => Boolean(button?.disabled) };
    }
    if (row.matches('.jini-office-slide-error')) return saveProblem({
        button: root.querySelector('.jini-office-slide-unsaved button.is-primary'), what: 'deck',
    });
    if (row.matches(viewerRows)) return { message: "Couldn't show this PDF.", actionLabel: 'Try again', run: reopen, keep: true };
    return { message: notDone };
}

function guardedProblem({ root, row, guard }: { root: HTMLElement; row: Element; guard: NonNullable<ReturnType<typeof editorSave>> }): OfficeProblem {
    const sheet = row.matches('.jini-office-spreadsheets__message');
    const latest = sheet && root.querySelector<HTMLButtonElement>('.jini-office-spreadsheets [data-action="latest"]');
    if (latest && !latest.hidden) return conflictProblem(latest);
    const what = sheet ? 'spreadsheet' : row.matches('.jini-office-docs-status') ? 'document' : 'deck';
    return { message: notSaved[what], actionLabel: 'Try again', keep: true,
        saved: () => !guard.unsaved(), run: async () => {
            if (editorSave({ row }) === guard && guard.unsaved()) await guard.save();
        } };
}

const notSaved = {
    spreadsheet: "Couldn't save this spreadsheet. Your latest changes are not saved yet.",
    document: "Couldn't save this document. Your latest changes are not saved yet.",
    deck: "Couldn't save this deck. Your latest changes are not saved yet.",
};

/** The page's own Save button is usable only while there is something left to save. */
function saveProblem({ button, what }: { button: HTMLButtonElement | null; what: keyof typeof notSaved }): OfficeProblem {
    if (!button || button.disabled || button.hidden) return { message: notDone };
    return { message: notSaved[what], actionLabel: 'Try again', run: () => button.click(), keep: true };
}

/** The spreadsheet page shows its own buttons for the two failures that leave changes unsaved. */
function sheetProblem({ root, reopen }: { root: HTMLElement; reopen: () => void }): OfficeProblem {
    const retry = root.querySelector<HTMLButtonElement>('.jini-office-spreadsheets [data-action="retry"]');
    if (retry && !retry.hidden) {
        return { message: notSaved.spreadsheet, actionLabel: 'Try again', run: () => retry.click(), keep: true };
    }
    const latest = root.querySelector<HTMLButtonElement>('.jini-office-spreadsheets [data-action="latest"]');
    if (latest && !latest.hidden) {
        return conflictProblem(latest);
    }
    if (!root.querySelector('[data-grid-surface]')) return { message: "Couldn't open this spreadsheet.", actionLabel: 'Try again', run: reopen };
    return { message: notDone };
}

function conflictProblem(latest: HTMLButtonElement): OfficeProblem {
    return { message: 'This spreadsheet changed somewhere else, so your latest changes are not saved.', actionLabel: 'Load latest version', run: () => latest.click(), keep: true };
}
