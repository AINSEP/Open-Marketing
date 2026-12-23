import { useEffect } from 'react';
import type { AppError } from '@open-marketing/contracts';

/** The error code and server text go to the log, never to the screen. */
export function usePluginProblemLog({ error }: { error: AppError }): void {
  useEffect(() => { console.warn('A plugin page did not open.', error.code, error.message); }, [error]);
}
