import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
type Failure = Parameters<ErrorReporter['record']>[0];
export type FailureReporter = { record(input: Failure, options?: Parameters<ErrorReporter['record']>[1]): void };

export function reportFailure({ reporter, runId, ...input }: Failure & { reporter?: FailureReporter; runId?: string }): void {
    try {
        if (runId) reporter?.record(input, { attributes: { 'om.run_id': runId } });
        else reporter?.record(input);
    }
    catch { /* Evidence cannot change the caller's result. */ }
}

