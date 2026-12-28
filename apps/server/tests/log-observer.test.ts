import { expect, it } from 'vitest';
import { createLogObserver } from '../src/composition/log-observer.js';

it('keeps failures and slow database calls, and drops the routine ones', () => {
    const lines: { operation: string; outcome: string }[] = [];
    const observer = createLogObserver({ clock: { now: () => 1 }, write: ({ text }) => { lines.push(JSON.parse(text)); } });
    const event = { correlationId: 'c', traceId: 't' };
    for (let index = 0; index < 500; index += 1) {
        observer.observe({ ...event, operation: 'server.db.query', outcome: 'started' });
        observer.observe({ ...event, operation: 'server.db.query', outcome: 'succeeded' });
    }
    observer.observe({ ...event, operation: 'server.db.query', outcome: 'failed.SqliteError' });
    observer.observe({ ...event, operation: 'server.db.connect', outcome: 'slow' });
    observer.observe({ ...event, operation: 'server.forms.worker', outcome: 'succeeded' });
    expect(lines.map(line => [line.operation, line.outcome])).toEqual([
        ['server.db.query', 'failed.SqliteError'], ['server.db.connect', 'slow'], ['server.forms.worker', 'succeeded'],
    ]);
});

it('writes a server error reply as an error line', () => {
    const levels: [string, string][] = [];
    const observer = createLogObserver({ clock: { now: () => 1 }, write: ({ text }) => { const line = JSON.parse(text); levels.push([line.outcome, line.level]); } });
    for (const outcome of ['200', '404', '500', '503'])
        observer.observe({ operation: 'server.http.request', outcome, correlationId: 'c', traceId: 't' });
    expect(levels).toEqual([['200', 'info'], ['404', 'info'], ['500', 'error'], ['503', 'error']]);
});
