import { describeProblem, viewerRows } from './office-recovery.js';
import { useEffect, useState, type RefObject } from 'react';

/** A failure in plain words, with the way to try again when there is one. */
export type OfficeProblem = {
    message: string; actionLabel?: string; run?: () => void | Promise<void>;
    /** Something is still unsaved or missing, so the toast cannot be closed: it holds the only way to try again. */
    keep?: boolean;
    /** For a page whose status row stays filled after a later save works. */
    saved?: () => boolean;
};

/** Spreadsheets and documents reuse one status row for progress and failures; `data-code` is set only for a failure. */
const statusRows = '.jini-office-spreadsheets__message, .jini-office-docs-status';
/** Slides and PDF add a row only for a failure. Rows inside their dialogs and side panels stay where they are. */
const errorRows = '.jini-office-slide-error, .jini-office-pdf-notice[role="alert"], :is(.jini-office-pdfs, .jini-office-pdfs-open) > p[role="alert"], ' + viewerRows;
/** office.css hides a row, and the retry button below it, once the toast has taken over. */
const takenOver = 'data-om-toasted';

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
    const clear = () => {
        failed?.row.removeAttribute(takenOver);
        failed = undefined;
        publish({ problem: null });
    };
    function report(row: Element) {
        const problem = describeProblem({ root, row, reopen });
        const active = { row, text: row.textContent ?? '', saved: problem.saved };
        failed = active;
        row.setAttribute(takenOver, '');
        const retry = async () => {
            if (active !== failed || !root.contains(row)) return;
            try { await problem.run?.(); }
            catch { return; }
            if (active === failed && problem.saved?.()) clear();
        };
        publish({ problem: { ...problem, run: problem.run && retry } });
    }
    const observer = new view.MutationObserver(records => {
        const reported = records.find(record => record.attributeName === 'data-code' && (record.target as Element).matches(statusRows));
        const status = reported?.target as Element | undefined;
        if (status && !status.hasAttribute('data-code')) {
            if (failed?.row === status) clear();
            return;
        }
        const row = status ?? newErrorRow({ root, failed });
        if (row) return report(row);
        if (!failed) return;
        // A status row that moved on to progress text shows again. An empty or removed row means the failure is over.
        const moved = failed.row.textContent !== failed.text;
        if (moved) failed.row.removeAttribute(takenOver);
        if (failed.row.isConnected && failed.row.textContent && !(moved && failed.saved?.())) return;
        clear();
    });
    observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['data-code'] });
    return () => { failed = undefined; observer.disconnect(); };
}

function newErrorRow({ root, failed }: { root: HTMLElement; failed?: { row: Element; text: string } }) {
    return [...root.querySelectorAll(errorRows)].find(row => !row.hasAttribute(takenOver)
        || (row === failed?.row && row.textContent !== failed.text));
}
