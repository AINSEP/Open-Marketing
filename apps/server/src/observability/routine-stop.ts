/** The scheduler says in the signal why it stopped a run. These two are not the job's own failure. */
export const routineStops: Readonly<Record<string, string>> = { ROUTINE_RUN_CANCELED: 'cancelled', ROUTINE_LIMIT_REACHED: 'limit_exceeded' };

/** Why the scheduler stopped this run, if it did. */
export function routineStop({ signal }: { signal?: AbortSignal | undefined }): { code: string; message: string } | undefined {
    const reason: unknown = signal?.aborted ? signal.reason : undefined;
    const code = reason instanceof Error ? String(Reflect.get(reason, 'code')) : '';
    return Object.hasOwn(routineStops, code) ? { code, message: (reason as Error).message } : undefined;
}
