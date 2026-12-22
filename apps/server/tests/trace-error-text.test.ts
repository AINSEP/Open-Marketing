import { expect, it } from 'vitest';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { withoutErrorText } from '../src/composition/sqlite-trace.js';

it('passes the error type but no message or stack to the always-on log', () => {
    const seen: unknown[] = [];
    const port = { reportError: (input: Parameters<ObservabilityPort['reportError']>[0]) => { seen.push(input); } } as unknown as ObservabilityPort;
    const context = { operation: 'server.http.owner' };
    withoutErrorText({ port }).reportError({ error: new TypeError('message text from a request'), context });
    const { error } = seen[0] as { error: Error };
    expect({ message: error.message, stack: error.stack }).toEqual({ message: 'TypeError', stack: undefined });
    expect(seen).toEqual([{ error, context }]);
});
