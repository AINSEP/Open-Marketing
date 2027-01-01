/** @vitest-environment jsdom */
import { expect, it } from 'vitest';
import { describeError, watchUncaughtErrors, type UncaughtError } from '../src/shared/observability/index.js';

function thrown({ message }: { message: string }): Error {
  const error = new TypeError(message);
  error.stack = `TypeError: ${message}\n    at send (https://host.test/assets/index-a1.js?key=private:4:9)`;
  return error;
}

it('keeps the real code position even when the masked message contains a fake frame', () => {
  const message = 'person@example.test\n    at https://host.test/private-token.js:1:1';
  expect(describeError({ error: thrown({ message }) })).toEqual({ errorName: 'TypeError', location: 'index-a1.js:4:9', errorMessage: expect.not.stringMatching(/person@example|private-token/u) });
  expect(describeError({ error: 'person@example.test' })).toEqual({ errorName: 'Error' });
});

it('keeps a bounded diagnostic message with the URL, email and credential masked', () => {
  const message = 'Cannot read page at https://private.example/secret for person@example.test token=short-secret';
  const result = describeError({ error: thrown({ message }) });
  expect(result.errorMessage).toContain('Cannot read page');
  expect(result.errorMessage).not.toMatch(/private\.example|person@example|short-secret/u);
  expect(describeError({ error: new Error('a'.repeat(1000)) }).errorMessage).toHaveLength(512);
});

it('reports each uncaught error once, stops at 20 and stops when told to', () => {
  const reports: UncaughtError[] = [];
  const stop = watchUncaughtErrors({ host: window, report: error => { reports.push(error); throw new Error('report failed'); } });
  const raise = ({ lineno }: { lineno: number }) => window.dispatchEvent(new ErrorEvent('error', { filename: 'https://host.test/a.js', lineno, colno: 1 }));
  raise({ lineno: 1 }); raise({ lineno: 1 });
  expect(reports).toEqual([{ errorCode: 'uncaught_error', errorName: 'Error', location: 'a.js:1:1' }]);
  for (let line = 2; line < 40; line++) raise({ lineno: line });
  expect(reports).toHaveLength(20);
  stop();
  raise({ lineno: 99 });
  expect(reports).toHaveLength(20);
});

it('counts suppressed and undeliverable page errors without interrupting the page', () => {
 let dropped = 0;
 const stop = watchUncaughtErrors({ host: window, report() { throw Error('offline'); },
  dropped() { dropped++; throw Error('metrics unavailable'); } });
 for (let i = 0; i < 2; i++) window.dispatchEvent(new ErrorEvent('error', { filename: 'app.js', lineno: 2, colno: 1 }));
 stop();
 expect(dropped).toBe(2);
});
