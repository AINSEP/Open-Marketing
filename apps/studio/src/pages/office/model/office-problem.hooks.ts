import { useEffect, useState, type RefObject } from 'react';

/** A failure in plain words, with the way to try again when there is one. */
export type OfficeProblem = {
    message: string; actionLabel?: string; run?: () => void;
    /** Something is still unsaved or missing, so the toast cannot be closed: it holds the only way to try again. */
    keep?: boolean;
    /** For a page whose status row stays filled after a later save works. */
    saved?: () => boolean;
};

/** Spreadsheets and documents reuse one status row for progress and failures; `data-code` is set only for a failure. */
const statusRows = '.jini-office-spreadsheets__message, .jini-office-docs-status';
/** The PDF viewer prints this in place of the pages when it cannot draw the file. */
const viewerRows = '.om-office__pdf-sheet > p[role="alert"], .jini-office-pdf-viewer p[role="alert"]';
/** Slides and PDF add a row only for a failure. Rows inside their dialogs and side panels stay where they are. */
const errorRows = '.jini-office-slide-error, .jini-office-pdf-notice[role="alert"], :is(.jini-office-pdfs, .jini-office-pdfs-open) > p[role="alert"], ' + viewerRows;
/** office.css hides a row, and the retry button below it, once the toast has taken over. */
const takenOver = 'data-om-toasted';
const notDone = "That didn't work. Please try again.";

/** Jini's pages print a failure as a bare row of technical text. The app says it in a toast instead. */
export function useOfficeProblem({ container, address, header, reopen }: {
    container: RefObject<HTMLElement | null>; address: string; header: { problem?: OfficeProblem } | null; reopen: () => void;
}) {
    // Kept with its address, so one file's failure is never shown on the next one.
    const [held, setHeld] = useState<{ address: string; problem: OfficeProblem } | null>(null);
    useEffect(() => {
        const root = container.current;
        if (!root) return undefined;
        return watchOfficeProblems({ root, reopen, publish: ({ problem }) => setHeld(problem && { address, problem }) });
    }, [container, address, reopen]);
    // A tab-row command publishes a new problem each time it fails, so a closed one stays closed.
    const [closed, setClosed] = useState<OfficeProblem>();
    const command = header?.problem;
    if (command && command !== closed) {
        const close = () => setClosed(command);
        const { run } = command;
        return { problem: { ...command, run: run && (() => { close(); run(); }) }, dismiss: close };
    }
    return { problem: held?.address === address ? held.problem : null, dismiss: () => setHeld(null) };
}

export function watchOfficeProblems({ root, reopen, publish }: {
    root: HTMLElement; reopen: () => void; publish: (required: { problem: OfficeProblem | null }) => void;
}) {
    const view = root.ownerDocument.defaultView;
    if (!view) return () => undefined;
    let failed: { row: Element; text: string; saved?: () => boolean } | undefined;
    const observer = new view.MutationObserver(records => {
        const reported = records.find(record => record.attributeName === 'data-code' && (record.target as Element).matches(statusRows));
        const row = (reported?.target as Element | undefined) ?? newErrorRow({ root, failed });
        if (row) {
            const problem = describeProblem({ root, row, reopen });
            failed = { row, text: row.textContent ?? '', saved: problem.saved };
            row.setAttribute(takenOver, '');
            publish({ problem });
            return;
        }
        if (!failed) return;
        // A status row that moved on to progress text shows again. An empty or removed row means the failure is over.
        const moved = failed.row.textContent !== failed.text;
        if (moved) failed.row.removeAttribute(takenOver);
        if (failed.row.isConnected && failed.row.textContent && !(moved && failed.saved?.())) return;
        failed = undefined;
        publish({ problem: null });
    });
    observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['data-code'] });
    return () => observer.disconnect();
}

function newErrorRow({ root, failed }: { root: HTMLElement; failed?: { row: Element; text: string } }) {
    return [...root.querySelectorAll(errorRows)].find(row => !row.hasAttribute(takenOver)
        || (row === failed?.row && row.textContent !== failed.text));
}

function describeProblem({ root, row, reopen }: { root: HTMLElement; row: Element; reopen: () => void }): OfficeProblem {
    if (row.matches('.jini-office-spreadsheets__message')) return sheetProblem({ root, reopen });
    // Jini gives the document buttons no names. Save is the second in its row.
    if (row.matches('.jini-office-docs-status')) {
        const button = root.querySelector<HTMLButtonElement>('.jini-office-docs-actions > button:nth-of-type(2)');
        return { ...saveProblem({ button, what: 'document' }), saved: () => Boolean(button?.disabled) };
    }
    if (row.matches('.jini-office-slide-error')) return saveProblem({
        button: root.querySelector('.jini-office-slide-unsaved button.is-primary'), what: 'deck',
    });
    if (row.matches(viewerRows)) return { message: "Couldn't show this PDF.", actionLabel: 'Try again', run: reopen, keep: true };
    return { message: notDone };
}

const notSaved = {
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
        return { message: "Couldn't save this spreadsheet. Your latest changes are not saved yet.", actionLabel: 'Try again', run: () => retry.click(), keep: true };
    }
    const latest = root.querySelector<HTMLButtonElement>('.jini-office-spreadsheets [data-action="latest"]');
    if (latest && !latest.hidden) {
        return { message: 'This spreadsheet changed somewhere else, so your latest changes are not saved.', actionLabel: 'Load latest version', run: () => latest.click(), keep: true };
    }
    if (!root.querySelector('[data-grid-surface]')) return { message: "Couldn't open this spreadsheet.", actionLabel: 'Try again', run: reopen };
    return { message: notDone };
}
