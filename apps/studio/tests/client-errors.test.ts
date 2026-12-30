/** @vitest-environment jsdom */
import { expect, it } from 'vitest';
import { describeError, watchUncaughtErrors, type UncaughtError } from '../src/shared/observability/index.js';

function thrown({ message }: { message: string }): Error {
  const error = new TypeError(message);
  error.stack = `TypeError: ${message}\n    at send (https://host.test/assets/index-a1.js?key=private:4:9)`;
  return error;
}

it('keeps only the error name and code position, never the message', () => {
  const message = 'person@example.test\n    at https://host.test/private-token.js:1:1';
  expect(describeError({ error: thrown({ message }) })).toEqual({ errorName: 'TypeError', location: 'index-a1.js:4:9' });
  expect(describeError({ error: 'person@example.test' })).toEqual({ errorName: 'Error' });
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
