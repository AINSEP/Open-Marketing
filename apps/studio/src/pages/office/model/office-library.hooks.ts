import { useState } from 'react';

export function describeError({ error }: { error: unknown }) {
    return error instanceof Error ? error.message : String(error);
}

/** The busy, status and error state Jini's Office pages show around one Library action. */
export function useLibraryAction() {
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState('');
    const [error, setError] = useState('');
    const run = async ({ work }: { work(): Promise<string | void> }) => {
        setBusy(true);
        setError('');
        setStatus('');
        try { setStatus(await work() ?? ''); }
        catch (reason) { setError(describeError({ error: reason })); }
        finally { setBusy(false); }
    };
    return { busy, status, error, run };
}
